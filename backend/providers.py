import base64
import json
import socket
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from uuid import uuid4

from .contracts import Fault, check, strict_json


AUTH_URL = "https://ngw.devices.sberbank.ru:9443/api/v2/oauth"
CHAT_URL = "https://api.giga.chat/v1/chat/completions"
MODEL = "GigaChat-3-Ultra"
SCOPE = "GIGACHAT_API_PERS"
MODELS = {"GigaChat", "GigaChat-2", "GigaChat-2-Pro", "GigaChat-2-Max", MODEL}
PROMPT_VERSION = "thundercat_system_v1"


class Redirects(urllib.request.HTTPRedirectHandler):
    def __init__(self, google=False):
        self.google = google

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        dest = urllib.parse.urlparse(newurl)
        if self.google and code in (301, 302, 303) and dest.scheme == "https" and (
                dest.hostname == "script.googleusercontent.com" and dest.port in (None, 443)
                and not dest.username and not dest.password):
            return urllib.request.Request(newurl, method="GET")
        raise Fault("redirect")


class Transport:
    def __init__(self, ca_bundle=None, google=False, ca_b64=None):
        try:
            context = ssl.create_default_context()
            if ca_bundle:
                context.load_verify_locations(cafile=ca_bundle)
            if ca_b64:
                context.load_verify_locations(cadata=base64.b64decode(ca_b64, validate=True).decode("ascii"))
        except (OSError, ValueError, ssl.SSLError):
            raise Fault("certificate_configuration") from None
        self.opener = urllib.request.build_opener(urllib.request.HTTPSHandler(context=context), Redirects(google))

    def post(self, url, data, headers, timeout=10, max_bytes=65536):
        deadline = time.monotonic() + timeout
        try:
            with self.opener.open(urllib.request.Request(url, data, headers, method="POST"),
                                  timeout=timeout) as response:
                body = bytearray()
                while True:
                    remaining = deadline - time.monotonic()
                    if remaining <= 0:
                        raise Fault("timeout")
                    # read1 returns after one buffered/socket read, so the deadline is checked between chunks.
                    raw = getattr(response.fp, "raw", None)
                    connection = getattr(raw, "_sock", None)
                    if connection is not None:
                        connection.settimeout(remaining)
                    chunk = response.read1(min(8192, max_bytes + 1 - len(body)))
                    if not chunk:
                        break
                    body.extend(chunk)
                    if len(body) > max_bytes:
                        raise Fault("response_size")
        except urllib.error.HTTPError as error:
            code = error.code
            error.close()
            raise Fault("auth" if code in (401, 403) else "provider_rate_limit" if code == 429 else "provider_http") from None
        except (TimeoutError, socket.timeout):
            raise Fault("timeout") from None
        except urllib.error.URLError as error:
            reason = error.reason
            code = "tls" if isinstance(reason, ssl.SSLError) else "timeout" if isinstance(reason, TimeoutError) else "network"
            raise Fault(code) from None
        except (ssl.SSLError, OSError) as error:
            raise Fault("tls" if isinstance(error, ssl.SSLError) else "network") from None
        try:
            return strict_json(body.decode("utf-8"))
        except (UnicodeError, ValueError, RecursionError):
            raise Fault("provider_json") from None


class GigaChat:
    label = "gigachat"

    def __init__(self, env, prompt, transport=None, clock=time.time):
        self.auth_key = env.get("GIGACHAT_AUTH_KEY", "").removeprefix("Basic ").strip()
        self.scope = env.get("GIGACHAT_SCOPE", SCOPE)
        self.model = env.get("GIGACHAT_MODEL", MODEL)
        self.prompt = prompt
        self.clock = clock
        self.token = ""
        self.expires = 0
        self.lock = threading.Lock()
        self.error = None
        if env.get("GIGACHAT_ENABLE_FREE_REQUESTS", "").lower() != "true" or not self.auth_key:
            self.error = "gigachat_unconfigured"
        elif self.scope != SCOPE or self.model != MODEL:
            self.error = "free_scope_or_model"
        try:
            self.transport = transport or Transport(env.get("GIGACHAT_CA_BUNDLE") or None,
                                                    ca_b64=env.get("GIGACHAT_CA_PEM_BASE64"))
        except Fault as error:
            self.error = error.code

    @property
    def secrets(self):
        return self.auth_key, self.token

    def access_token(self, deadline):
        with self.lock:
            if self.token and self.clock() + 45 < self.expires:
                return self.token
            payload = self.transport.post(
                AUTH_URL, urllib.parse.urlencode({"scope": self.scope}).encode(),
                {"Authorization": "Basic " + self.auth_key, "RqUID": str(uuid4()),
                 "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json"},
                timeout=remaining(deadline), max_bytes=8192,
            )
            check(isinstance(payload, dict), "auth_response")
            token, expiry = payload.get("access_token"), payload.get("expires_at")
            check(isinstance(token, str) and 0 < len(token) <= 6000 and
                  not any(ch.isspace() for ch in token), "auth_response")
            check(type(expiry) in (int, float) and 0 < expiry < 10**14, "auth_response")
            expires = expiry / 1000 if expiry > 10**11 else expiry
            check(expires > self.clock(), "auth_response")
            self.token, self.expires = token, expires
            return token

    def complete(self, context, config):
        if self.error:
            raise Fault(self.error)
        deadline = time.monotonic() + config["ai_timeout_seconds"]
        token = self.access_token(deadline)
        data = {"model": self.model, "temperature": config["ai_temperature"],
                "max_tokens": config["ai_max_output_tokens"], "stream": False,
                "messages": [{"role": "system", "content": self.prompt},
                             {"role": "user", "content": json.dumps(context, ensure_ascii=False, separators=(",", ":"))}]}
        try:
            payload = self.transport.post(
                CHAT_URL, json.dumps(data, ensure_ascii=False).encode(),
                {"Authorization": "Bearer " + token, "Content-Type": "application/json",
                 "Accept": "application/json"}, timeout=remaining(deadline))
        except Fault as error:
            if error.code == "auth":
                with self.lock:
                    if self.token == token:
                        self.token, self.expires = "", 0
            raise
        return completion(payload)


def remaining(deadline):
    timeout = deadline - time.monotonic()
    if timeout <= 0:
        raise Fault("timeout")
    return timeout


def completion(payload):
    try:
        choice = payload["choices"][0]
        content = choice["message"]["content"]
        finish = choice.get("finish_reason")
    except (KeyError, TypeError, IndexError, AttributeError):
        raise Fault("provider_shape") from None
    usage = payload.get("usage")
    tokens = {}
    if isinstance(usage, dict):
        for external, internal in (("prompt_tokens", "input_tokens"), ("completion_tokens", "output_tokens"),
                                   ("total_tokens", "total_tokens")):
            value = usage.get(external)
            if type(value) is int and 0 <= value <= 10**9:
                tokens[internal] = value
    if finish not in ("stop", None):
        raise Fault("response_truncated")
    return content, tokens


class Sheets:
    def __init__(self, env, transport=None):
        self.url = env.get("THUNDERCAT_SHEETS_URL", "")
        self.secret = env.get("THUNDERCAT_SHEETS_SECRET", "")
        self.transport = transport or Transport(google=True)
        try:
            url = urllib.parse.urlparse(self.url)
            valid = (url.scheme == "https" and url.hostname == "script.google.com" and
                     url.port in (None, 443) and not (url.query or url.fragment or url.username or url.password) and
                     url.path.startswith("/macros/s/") and url.path.endswith("/exec"))
        except ValueError:
            valid = False
        self.enabled = valid and 32 <= len(self.secret) <= 256

    def request(self, action, **data):
        check(self.enabled, "sheets_unconfigured")
        body = json.dumps({"action": action, "secret": self.secret, **data}, ensure_ascii=False).encode()
        try:
            result = self.transport.post(self.url, body, {"Content-Type": "application/json", "Accept": "application/json"},
                                         timeout=10, max_bytes=131072)
        except Fault as error:
            raise Fault("sheets_" + error.code) from None
        check(isinstance(result, dict), "sheets_response")
        if result.get("ok") is not True:
            code = result.get("error")
            known = {"auth", "busy", "invalid_request", "sheet_schema", "sheet_io"}
            raise Fault("sheets_" + code if isinstance(code, str) and code in known else "sheets_response")
        return result.get("data")

