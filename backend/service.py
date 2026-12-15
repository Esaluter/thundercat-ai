import json
import logging
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

from .analytics import Outbox, error_row, frontend_rows, public_fields, serialize
from .config import DEFAULTS, ROOT, Config, atomic_json, environment, now_iso
from .contracts import Fault, check, context_from, decision_from, uuid_string
from .providers import GigaChat, MODELS, PROMPT_VERSION, Sheets


class Budget:
    def __init__(self, path, clock=time.time, shared=False):
        self.shared = shared
        self.path, self.clock = path, clock
        self.lock = threading.RLock()
        self.data = {"day": "", "daily": 0, "sessions": {}}
        self.broken = False
        if path.is_file():
            try:
                saved = json.loads(path.read_text(encoding="utf-8"))
                check(isinstance(saved["sessions"], dict) and type(saved["daily"]) is int and
                      saved["daily"] >= 0 and isinstance(saved["day"], str), "budget_state")
                check(all(uuid_string(sid) and isinstance(item, list) and len(item) == 2
                          and type(item[0]) is int and item[0] >= 0 and type(item[1]) in (int, float)
                          for sid, item in saved["sessions"].items()), "budget_state")
                if shared:
                    day = saved["day"]
                    check((not day and not saved["daily"] and not saved["sessions"]) or
                          (len(day) == 10 and datetime.strptime(day, "%Y-%m-%d").date().isoformat() == day
                           and saved["daily"] <= 200 and len(saved["sessions"]) <= 4096), "budget_state")
                self.data = saved
            except (Fault, OSError, ValueError, KeyError, TypeError):
                self.broken = True

    def metrics(self, sid, cfg, now=None):
        with self.lock:
            now = self.clock() if now is None else now
            day = datetime.fromtimestamp(now, timezone.utc).date().isoformat()
            daily = self.data["daily"] if day == self.data["day"] else 0
            count, last = self.data["sessions"].get(sid, [0, 0])
            if self.shared:
                last = max((item[1] for item in self.data["sessions"].values()), default=0)
            left = min(cfg["ai_max_requests_per_day"] - daily, cfg["ai_max_requests_per_session"] - count)
            return {"daily": daily, "session": count, "remaining": max(0, left), "blocked": self.broken,
                    "next_seconds": max(0, round(cfg["ai_min_interval_seconds"] - (now - last) + .499))}
    
    def reserve(self, sid, cfg):
        with self.lock:
            check(not self.broken, "budget_state")
            now = self.clock()
            stats = self.metrics(sid, cfg, now)
            check(stats["daily"] < cfg["ai_max_requests_per_day"], "daily_limit")
            check(stats["session"] < cfg["ai_max_requests_per_session"], "session_limit")
            if self.shared:
                check(self.data["day"] <= datetime.fromtimestamp(now, timezone.utc).date().isoformat(), "budget_state")
                check(all(now - item[1] >= cfg["ai_min_interval_seconds"]
                          for item in self.data["sessions"].values()), "rate_limit")
            previous = self.data["sessions"].get(sid)
            check(not previous or now - previous[1] >= cfg["ai_min_interval_seconds"], "rate_limit")
            sessions = self.data["sessions"].copy()
            if len(sessions) >= 4096 and sid not in sessions:
                # A session identifier remains protected while it is retained; prune only inactive entries.
                sessions = {k: v for k, v in sessions.items() if now - v[1] < 14 * 86400}
                check(len(sessions) < 4096, "budget_state")
            sessions[sid] = [stats["session"] + 1, now]
            candidate = {"day": datetime.fromtimestamp(now, timezone.utc).date().isoformat(),
                         "daily": stats["daily"] + 1, "sessions": sessions}
            try:
                atomic_json(self.path, candidate)
            except OSError:
                raise Fault("budget_write") from None
            self.data = candidate


class MockGiga:
    label = "mock"
    model = "local-mock"
    error = None
    secrets = ()

    def complete(self, context, config):
        action = next((x for x in ("watch", "rest", "inspect", "nap", "settle") if x in context["available_actions"]),
                      next(iter(context["available_actions"])))
        captions = ("Ведёт наблюдение за подозрительной горой.", "Keeping an eye on a suspicious mountain.")
        answer = {"action": action, "target": context["available_actions"][action][0], "emotion": "curious",
                  "duration_seconds": 7, "caption_ru": captions[0], "caption_en": captions[1]}
        return serialize(answer), {}


class Service:
    def __init__(self, env=None, runtime=None, provider=None, gateway=None, clock=time.time):
        self.env = env if env is not None else environment()
        default_runtime = ROOT / 'backend' / ('.runtime-mock' if self.env.get('THUNDERCAT_MOCK') == '1' else '.runtime')
        self.runtime = runtime or Path(self.env.get("THUNDERCAT_RUNTIME_DIR", default_runtime))
        self.clock = clock
        self.config = Config(self.runtime / "config.json", self.env)
        self.public = self.env.get("THUNDERCAT_PUBLIC") == "1"
        self.budget = Budget(self.runtime / "budget.json", clock, self.public)
        self.gateway = gateway if gateway is not None else Sheets({} if self.env.get('THUNDERCAT_MOCK') == '1' else self.env)
        self.outbox = Outbox(self.runtime / "outbox.json", self.gateway, self.config, clock)
        self.outbox.test = not self.public or self.env.get("THUNDERCAT_STAGE") != "production"
        prompt = (ROOT / "backend" / "prompts" / (PROMPT_VERSION + ".txt")).read_text(encoding="utf-8")
        self.provider = provider if provider is not None else (
            MockGiga() if self.env.get("THUNDERCAT_MOCK") == "1" else GigaChat(self.env, prompt))
        self.ai_lock = threading.Lock()
        self.config_lock = threading.Lock()
        self.config_error = "config_pending" if self.public else None
        self.provider_status = self.provider.error or "unchecked"
        self.retry_at = 0
        self.stop = threading.Event()
        self.background = None
        self.operations = {"config": threading.Event(), "flush": threading.Event(), "ping": threading.Event()}
        self.wakeup = threading.Event()

    def sanitize(self):
        return (*self.provider.secrets, self.env.get("THUNDERCAT_SHEETS_SECRET", ""))

    def record(self, rows):
        try:
            self.outbox.append(rows, self.sanitize())
        except OSError:
            logging.warning("analytics_local_write_failed")

    def status(self, sid=""):
        cfg = self.config.view()
        model = self.provider.model
        if self.provider.label == 'gigachat' and model not in MODELS:
            model = ""
        return {"backend": True, "config": cfg, "config_at": self.config.updated, "config_error": self.config_error,
                "config_warnings": self.config.warnings, "sheets": self.outbox.metrics(),
                "ai": {"provider": self.provider.label, "available": not self.provider.error, "status": self.provider_status,
                       "model": model, "prompt_version": PROMPT_VERSION, "busy": self.ai_lock.locked(),
                       "retry_seconds": max(0, round(self.retry_at - self.clock())), **self.budget.metrics(sid, cfg)}}

    def decision(self, data):
        sid, context = context_from(data)
        cfg = self.config.view()
        trigger = context["trigger"]
        if self.public:
            check(self.config.updated and not self.config_error, "config_unavailable")
        check(cfg["ai_enabled"], "ai_disabled")
        check(trigger != "autonomous" or cfg["ai_autonomous_enabled"], "trigger_disabled")
        check(trigger != "user_interaction" or cfg["ai_reactions_enabled"], "trigger_disabled")
        check(not self.provider.error, self.provider.error or "unconfigured")
        check(self.ai_lock.acquire(False), "busy")
        try:
            check(self.clock() >= self.retry_at, "provider_backoff")
            self.budget.reserve(sid, cfg)
            return self._attempt(sid, context, cfg)
        finally:
            self.ai_lock.release()

    def _attempt(self, sid, context, cfg):
        rid = str(uuid4())
        start = time.monotonic()
        stamp = now_iso()
        decision, tokens, error = None, {}, None
        try:
            content, tokens = self.provider.complete(context, cfg)
            if tokens.get("output_tokens", 0) > cfg["ai_max_output_tokens"]:
                raise Fault("response_size")
            decision = decision_from(content, context, self.sanitize())
            self.provider_status = "available"
            self.retry_at = 0
        except Fault as failure:
            error = failure.code
            self.provider_status = error
            pause = 180 if error in {"auth", "auth_response"} else 60 if error in {
                "network", "tls", "timeout", "provider_rate_limit", "provider_http"} else 30
            self.retry_at = self.clock() + pause
        except Exception:
            error = "provider_internal"
            self.provider_status = error
            self.retry_at = self.clock() + 60
            logging.warning("provider_internal")
        latency = round((time.monotonic() - start) * 1000)
        row = {"request_id": rid, "timestamp": stamp, "session_id": sid, "provider": self.provider.label,
               "model": self.provider.model, "prompt_version": PROMPT_VERSION, "trigger": trigger_name(context),
               "context_json": serialize({**context, "local_test": self.outbox.test})[:5000], "available_actions": serialize(context["available_actions"]),
               "response_raw": serialize(decision)[:2000] if decision else "",
               "latency_ms": latency, "status": "fallback" if error else "ok", "fallback_reason": error or "", **tokens}
        if decision:
            row.update({"selected_action": decision["action"], "selected_target": decision["target"] or "",
                        **{key: decision[key] for key in ("emotion", "duration_seconds", "caption_ru", "caption_en")}})
        rows = [("AI_Requests", row)]
        if error:
            component = "validation" if error.startswith("invalid_") or error == "response_size" else "gigachat"
            rows.append(("Errors", error_row(error, component, sid, rid)))
        if trigger_name(context) != "diagnostic" or cfg["analytics_debug_enabled"]:
            self.record(rows)
        return {"ok": error is None, "error": error, "request_id": rid, "decision": decision,
                "elapsed_ms": latency, "tokens": tokens, "context": context,
                "provider": self.provider.label, "stats": self.status(sid)["ai"]}

    def telemetry(self, payload):
        if self.public:
            public_fields(payload)
        rows = frontend_rows(payload, self.config.view())
        if self.public:
            # Never store arbitrary client-supplied prose.
            for table, row in rows:
                if table == "Events":
                    row.pop("caption", None)
                if table == "Gramapuma":
                    row["phrase"] = ""
        try:
            self.outbox.append(rows, self.sanitize(), events=payload['events'], session_id=payload['session_id'])
        except OSError:
            logging.warning('analytics_telemetry_commit_failed')
            raise Fault('telemetry_storage') from None

    def refresh_config(self):
        if not self.gateway.enabled or not self.config_lock.acquire(False):
            return
        try:
            raw = self.gateway.request("get_config")
            try:
                if self.public and (not isinstance(raw, dict) or not DEFAULTS.keys() <= raw.keys()):
                    raise Fault("config_invalid")
                self.config.apply(raw)
                if self.public and self.config.warnings:
                    raise Fault("config_invalid")
            except (OSError, ValueError):
                raise Fault("config_invalid") from None
            self.config_error = None
            self.outbox.status = "connected"
            if self.config.warnings:
                self.record([("Errors", error_row("config_fields", "configuration"))])
        except Fault as failure:
            self.config_error = failure.code
            self.outbox.status = failure.code
            logging.warning("config_refresh_failed:%s", failure.code)
        finally:
            self.config_lock.release()

    def ping(self):
        if not self.gateway.enabled:
            return
        try:
            self.gateway.request("ping")
            self.outbox.status = "connected"
        except Fault as failure:
            self.outbox.status = failure.code

    def schedule(self, operation):
        self.operations[operation].set()
        self.wakeup.set()

    def _background(self):
        next_config, next_flush = 0, 0
        while not self.stop.is_set():
            now = self.clock()
            try:
                if self.operations["ping"].is_set():
                    self.operations["ping"].clear()
                    self.ping()
                if self.operations["config"].is_set() or now >= next_config:
                    self.operations["config"].clear()
                    self.refresh_config()
                    next_config = self.clock() + 120
                if self.operations["flush"].is_set() or now >= next_flush:
                    self.operations["flush"].clear()
                    self.outbox.expire_sessions()
                    self.outbox.flush()
                    next_flush = self.clock() + self.config.view()["analytics_flush_interval_seconds"]
            except (OSError, Fault):
                logging.warning("background_storage_error")
            self.wakeup.wait(1)
            self.wakeup.clear()

    def start(self):
        self.background = threading.Thread(target=self._background, name="thundercat-sync", daemon=True)
        self.background.start()

    def close(self):
        self.stop.set()
        self.wakeup.set()
        if self.background:
            self.background.join(12)


def trigger_name(context):
    return context["trigger"]

