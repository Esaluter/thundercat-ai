import os
import socket
import subprocess
import threading
import time
import urllib.request
from contextlib import contextmanager

from .config import ROOT, environment
from .server import create_server
from .service import Service


@contextmanager
def launcher_lock(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as guard:
        guard.seek(0)
        if os.name == "nt":
            import msvcrt
            try:
                msvcrt.locking(guard.fileno(), msvcrt.LK_NBLCK, 1)
            except OSError:
                raise SystemExit("ThunderCat is already running via start.cmd.") from None
        else:
            import fcntl
            try:
                fcntl.flock(guard.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                raise SystemExit("ThunderCat is already running via start.cmd.") from None
        yield


def available_frontend(start):
    for port in range(start, min(65536, start + 8)):
        try:
            with socket.socket() as sock:
                sock.bind(("127.0.0.1", port))
                return port
        except OSError:
            continue
    raise SystemExit("Frontend ports are occupied. Configure THUNDERCAT_FRONTEND_PORT.")


def run():
    env = environment()
    service = Service(env)
    with launcher_lock(ROOT / "backend" / ".runtime" / "launcher.lock"):
        front = available_frontend(int(env.get("THUNDERCAT_FRONTEND_PORT", "5173")))
        first = int(env.get("THUNDERCAT_BACKEND_PORT", "8000"))
        origins = {f"http://127.0.0.1:{front}", f"http://localhost:{front}"}
        for port in range(first, min(65536, first + 8)):
            try:
                server = create_server(port, service, origins)
                break
            except OSError:
                continue
        else:
            raise SystemExit("Backend ports are occupied. Configure THUNDERCAT_BACKEND_PORT.")
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        child = None
        try:
            service.start()
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=3) as health:
                if health.status != 200 or b"thundercat" not in health.read(256):
                    raise RuntimeError("Unexpected health response")
            print(f"Frontend http://127.0.0.1:{front}/ | Backend http://127.0.0.1:{port}/api/health", flush=True)
            args = ["node", str(ROOT / "node_modules" / "vite" / "bin" / "vite.js"),
                    "--host", "127.0.0.1", "--port", str(front), "--strictPort"]
            if env.get("THUNDERCAT_NO_OPEN") != "1":
                args.append("--open")
            # Only the port is needed by Vite. Do not pass secrets from the Python configuration.
            allowed_env = {k: v for k, v in os.environ.items() if not k.upper().startswith(("THUNDERCAT_", "GIGACHAT_", "VITE_"))}
            child = subprocess.Popen(args, cwd=ROOT, env={**allowed_env, "THUNDERCAT_BACKEND_PORT": str(port)})
            return child.wait()
        except KeyboardInterrupt:
            return 0
        except (RuntimeError, OSError) as error:
            print(f"Local launch failed: {type(error).__name__}. Try start.cmd --frontend-only.", flush=True)
            time.sleep(.2)
            return 1
        finally:
            if child is not None and child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=4)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait()
            server.shutdown()
            server.server_close()
            service.close()


if __name__ == "__main__":
    raise SystemExit(run())

