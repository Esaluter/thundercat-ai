import argparse
import json
import logging
import socket
import threading
import time
from collections import deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

from .config import environment
from .contracts import Fault, check, strict_json, uuid_string
from .service import Service


class LocalServer(ThreadingHTTPServer):
    daemon_threads = False

    def __init__(self, *args):
        self.slots = threading.BoundedSemaphore(24)
        self.lock = threading.Lock()
        self.sessions = {}
        self.windows = {"all": deque(), "telemetry": deque(), "decision": deque()}
        super().__init__(*args)

    def allow(self, name, limit):
        with self.lock:
            now = time.monotonic()
            window = self.windows[name]
            while window and window[0] <= now - 60:
                window.popleft()
            if len(window) >= limit:
                return False
            window.append(now)
            return True

    def admit_batch(self, sid, size):
        with self.lock:
            now = time.monotonic()
            self.sessions = {k: v for k, v in self.sessions.items() if now - v < 5}
            if sid in self.sessions:
                return False
            window = self.windows.setdefault("rows", deque())
            while window and window[0] <= now - 60:
                window.popleft()
            if len(window) + size > 180:
                return False
            self.sessions[sid] = now
            window.extend([now] * size)
            return True

    def process_request(self, request, client_address):
        if not self.slots.acquire(False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self.slots.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.slots.release()

    def handle_error(self, _request, _client_address):
        return  # Disconnects are expected. Do not log client-controlled traffic.


class Handler(BaseHTTPRequestHandler):
    server_version = "ThunderCat"
    sys_version = ""

    def send_error(self, code, message=None, explain=None):
        self.close_connection = True
        self.reply({"ok": False, "error": "http_error"}, code)

    def log_message(self, _format, *_args):
        # Request URLs, headers, client addresses and body content are private.
        return

    def address_string(self):
        return "local"

    def setup(self):
        super().setup()
        self.connection.settimeout(12)

    def reply(self, data, status=200):
        body = json.dumps(data, ensure_ascii=False, allow_nan=False).encode()
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            origin = getattr(self, "headers", {}).get("Origin")
            if origin in self.server.origins:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        except (ConnectionError, TimeoutError):
            return

    def authenticate_origin(self):
        host = self.headers.get("Host", "")
        port = self.server.server_port
        check(self.server.public or host in {f"127.0.0.1:{port}", f"localhost:{port}"}, "host")
        check(len(self.headers.get_all("Origin", [])) <= 1, "origin")
        check(self.headers.get("Origin") in ({None} | self.server.origins), "origin")
        check(self.headers.get("Sec-Fetch-Site") != "cross-site" or
              self.headers.get("Origin") in self.server.origins, "origin")

    def do_OPTIONS(self):
        try:
            if self.server.public and not self.server.allow("all", 600):
                return self.reply({"ok": False, "error": "rate_limit"}, 429)
            self.authenticate_origin()
            self.send_response(204)
            origin = getattr(self, "headers", {}).get("Origin")
            if origin in self.server.origins:
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Access-Control-Allow-Headers", "Content-Type")
                self.send_header("Access-Control-Allow-Methods", "GET, POST")
                self.send_header("Vary", "Origin")
            self.end_headers()
        except Fault as error:
            self.reply({"ok": False, "error": error.code}, 403)

    def do_GET(self):
        try:
            if self.server.public and not self.server.allow("all", 600):
                return self.reply({"ok": False, "error": "rate_limit"}, 429)
            self.authenticate_origin()
            path = urlsplit(self.path)
            if path.path == "/api/health":
                self.reply({"ok": True, "backend": "thundercat"})
            elif path.path == "/api/status":
                sid = parse_qs(path.query).get("sid", [""])[0]
                self.reply(self.server.service.status(sid if uuid_string(sid) else ""))
            else:
                self.reply({"ok": False, "error": "not_found"}, 404)
        except (Fault, ValueError) as error:
            self.reply({"ok": False, "error": getattr(error, "code", "request")}, 403)

    def do_POST(self):
        path = ''
        try:
            if self.server.public and not self.server.allow("all", 600):
                return self.reply({"ok": False, "error": "rate_limit"}, 429)
            self.authenticate_origin()
            path = urlsplit(self.path).path
            check(self.headers.get_content_type() == "application/json", "content_type")
            check(not self.headers.get("Transfer-Encoding"), "content_type")
            if self.server.public:
                if path not in ("/api/decision", "/api/telemetry"):
                    return self.reply({"ok": False, "error": "not_found"}, 404)
                if not self.server.allow(path.split("/")[-1], 30 if path == "/api/telemetry" else 60):
                    return self.reply({"ok": False, "error": "rate_limit"}, 429)
            check(len(self.headers.get_all("Content-Length", [])) == 1, "request_size")
            length = int(self.headers.get("Content-Length", "0"))
            check(0 < length <= (65536 if path == "/api/telemetry" else 8192), "request_size")
            raw = self.rfile.read(length)
            check(len(raw) == length, "request_size")
            data = strict_json(raw.decode("utf-8"))
            check(isinstance(data, dict), "invalid_body")
            if path == "/api/decision":
                self.reply(self.server.service.decision(data))
            elif path == "/api/telemetry":
                if self.server.public:
                    check(uuid_string(data.get("session_id")) and isinstance(data.get("events"), list)
                          and isinstance(data.get("visits"), list), "telemetry_schema")
                    size = 1 + len(data["events"]) + len(data["visits"])
                    if not self.server.admit_batch(data["session_id"], size):
                        return self.reply({"ok": False, "error": "rate_limit"}, 429)
                self.server.service.telemetry(data)
                self.reply({"ok": True})
            elif path in ("/api/control/config", "/api/control/ping", "/api/control/flush"):
                check(not data, "invalid_body")
                self.server.service.schedule(path.rsplit("/", 1)[-1])
                self.reply({"ok": True, "scheduled": True})
            else:
                self.reply({"ok": False, "error": "not_found"}, 404)
        except Fault as error:
            status = 403 if error.code in {"host", "origin"} else 503 if error.code == 'telemetry_storage' else 200 if path == "/api/decision" and error.code not in {
                "invalid_context", "content_type", "request_size", "invalid_body"} else 400
            self.reply({"ok": False, "error": error.code}, status)
        except (ValueError, UnicodeError, RecursionError, socket.timeout):
            self.reply({"ok": False, "error": "invalid_body"}, 400)
        except Exception as error:
            logging.warning('http_internal:%s', type(error).__name__)
            self.reply({"ok": False, "error": "backend_internal"}, 500)


def create_server(port, service, origins, public=False):
    server = LocalServer(("0.0.0.0" if public else "127.0.0.1", port), Handler)
    server.public = public
    server.service = service
    server.origins = origins
    return server


def main():
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    env = environment()
    args = argparse.ArgumentParser()
    args.add_argument("--port", type=int, default=int(env.get("THUNDERCAT_BACKEND_PORT", "8000")))
    args.add_argument("--frontend-port", type=int, default=int(env.get("THUNDERCAT_FRONTEND_PORT", "5173")))
    parsed = args.parse_args()
    origins = {f"http://127.0.0.1:{parsed.frontend_port}", f"http://localhost:{parsed.frontend_port}"}
    service = Service(env)
    try:
        server = create_server(parsed.port, service, origins)
    except OSError:
        raise SystemExit(f"Backend port {parsed.port} is unavailable.")
    service.start()
    print(f"ThunderCat backend http://127.0.0.1:{server.server_port}/api/health", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        service.close()


if __name__ == "__main__":
    main()

