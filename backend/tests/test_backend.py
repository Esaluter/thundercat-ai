import json
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
import urllib.error
import urllib.request
from pathlib import Path
from uuid import uuid4

from backend.analytics import Outbox, error_row, frontend_rows
from backend.config import Config, atomic_json, now_iso, validate_config
from backend.contracts import Fault, context_from, decision_from
from backend.providers import AUTH_URL, CHAT_URL, MODEL, GigaChat, Sheets
from backend.server import create_server
from backend.service import Budget, MockGiga, Service


def context(sid=None):
    return {"session_id": sid or str(uuid4()), "trigger": "session_start", "language": "ru",
            "state": {"energy": 60, "hunger": 48, "mood": 60, "curiosity": 75, "irritation": 15, "play": 50},
            "current_action": "idle", "weather": "calm", "food": True, "recent_interactions": ["pet"],
            "recent_actions": ["wander"], "available_actions": ["hiss", "eat", "watch", "hunt"], "guard_recent": False}


def safe_decision(**fields):
    return {"action": "watch", "target": "view", "emotion": "curious", "duration_seconds": 8,
            "caption_ru": "Проверяет горизонт.", "caption_en": "Monitoring the horizon.", **fields}


def telemetry(sid, **fields):
    stamp = now_iso()
    session = {"started_at": stamp, "last_activity_at": stamp, "language": "ru"}
    return {"session_id": sid, "session": session, "events": [], "visits": [], **fields}


class Fake:
    enabled = True

    def __init__(self):
        self.calls = []
        self.failure = None
        self.values = {"ai_enabled": True, "ai_max_requests_per_day": 4}

    def request(self, action, **data):
        self.calls.append((action, data))
        if self.failure:
            raise Fault(self.failure)
        if action == "get_config":
            return self.values
        if action == "write_batch":
            return {"accepted": len(data["items"])}
        return {"gateway": "thundercat-v1"}


class TemporaryCase(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)


class Contracts(unittest.TestCase):
    def test_context_removes_unavailable_actions_and_session_identity(self):
        data = context()
        data["food"] = False
        sid, clean = context_from(data)
        self.assertEqual(sid, data["session_id"])
        self.assertNotIn("session_id", clean)
        self.assertEqual(clean["available_actions"], {"watch": ["view"], "hunt": ["butterfly", "toy"]})

    def test_refuses_free_text_invalid_needs_and_unknown_targets(self):
        for extra in [{"prompt": "hello"}, {"current_action": []}, {"state": {"energy": 10**400}}]:
            with self.subTest(extra=extra), self.assertRaises(Fault):
                context_from({**context(), **extra})
        _, clean = context_from(context())
        cases = [("bad", "invalid_json"),
                 ('{"action":"watch","action":"rest"}', "invalid_json"),
                 ("a" * 4097, "response_size"),
                 (json.dumps(safe_decision(action="invalid")), "invalid_action"),
                 (json.dumps(safe_decision(target="box")), "invalid_target"),
                 (json.dumps(safe_decision(emotion=[])), "invalid_emotion"),
                 (json.dumps(safe_decision(duration_seconds=99)), "invalid_duration"),
                 (json.dumps(safe_decision(caption_en="Bearer sample")), "invalid_caption"),
                 (json.dumps(safe_decision(caption_en="arbitrary-secret")), "invalid_caption")]
        for content, code in cases:
            with self.subTest(code=code), self.assertRaisesRegex(Fault, code):
                decision_from(content, clean, ("arbitrary-secret",))
        self.assertEqual(decision_from(json.dumps(safe_decision()), clean), safe_decision())


class Provider(unittest.TestCase):
    def test_oauth_chat_limits_token_cache_expiry_and_usage(self):
        class Transport:
            now = time.time()
            calls = []

            def post(self, url, data, headers, **options):
                self.calls.append((url, data, headers, options))
                if url == AUTH_URL:
                    return {"access_token": "mock_token", "expires_at": (self.now + 300) * 1000}
                return {"choices": [{"finish_reason": "stop", "message": {"content": json.dumps(safe_decision())}}],
                        "usage": {"prompt_tokens": 120, "completion_tokens": 35, "total_tokens": 155}}

        test = Transport()
        env = {"GIGACHAT_AUTH_KEY": "synthetic_key", "GIGACHAT_ENABLE_FREE_REQUESTS": "true"}
        provider = GigaChat(env, "prompt", test, lambda: test.now)
        conf, _ = validate_config({})
        _, submitted = context_from(context())
        _, usage = provider.complete(submitted, conf)
        provider.complete(submitted, conf)
        test.now += 260
        provider.complete(submitted, conf)
        self.assertEqual([r[0] for r in test.calls], [AUTH_URL, CHAT_URL, CHAT_URL, AUTH_URL, CHAT_URL])
        self.assertEqual(usage, {"input_tokens": 120, "output_tokens": 35, "total_tokens": 155})
        self.assertIn(b"scope=GIGACHAT_API_PERS", test.calls[0][1])
        self.assertTrue(test.calls[0][2]["RqUID"])
        chat = json.loads(test.calls[1][1])
        self.assertEqual((chat["max_tokens"], chat["temperature"], chat["model"]), (300, .7, MODEL))
        self.assertLessEqual(test.calls[1][3]["timeout"], 10)

    def test_freemium_gates_and_chat_auth_invalidates_cached_token(self):
        class AuthFailure:
            def post(self, url, *_args, **_kw):
                if url == AUTH_URL:
                    return {"access_token": "fallback-test", "expires_at": int(time.time() + 60)}
                raise Fault("auth")
        env = {"GIGACHAT_AUTH_KEY": "synthetic_key"}
        self.assertEqual(GigaChat(env, "", AuthFailure()).error, "gigachat_unconfigured")
        env["GIGACHAT_ENABLE_FREE_REQUESTS"] = "true"
        self.assertEqual(GigaChat({**env, "GIGACHAT_SCOPE": "business"}, "", AuthFailure()).error, "free_scope_or_model")
        provider = GigaChat(env, "", AuthFailure())
        with self.assertRaisesRegex(Fault, "auth"):
            provider.complete(context(), validate_config({})[0])
        self.assertEqual(provider.token, "")

    def test_gateway_contract_uses_only_post_body_and_requires_official_exec(self):
        class Transport:
            calls = []
            def post(self, url, data, headers, **options):
                self.calls.append((url, json.loads(data), headers, options))
                return {"ok": True, "data": {"accepted": 1}}
        transport = Transport()
        env = {"THUNDERCAT_SHEETS_URL": "https://script.google.com/macros/s/fake/exec", "THUNDERCAT_SHEETS_SECRET": "S" * 32}
        gateway = Sheets(env, transport)
        self.assertTrue(gateway.enabled)
        self.assertEqual(gateway.request("write_batch", items=[]), {"accepted": 1})
        url, body, headers, _ = transport.calls[0]
        self.assertIn("secret", body)
        self.assertNotIn("secret", url)
        self.assertNotIn("Authorization", headers)
        self.assertFalse(Sheets({**env, "THUNDERCAT_SHEETS_URL": "https://example.org/macros/s/x/exec"}, transport).enabled)
        self.assertFalse(Sheets({**env, "THUNDERCAT_SHEETS_URL": env["THUNDERCAT_SHEETS_URL"] + "?x=1"}, transport).enabled)


class Storage(TemporaryCase):
    def test_daily_limit_and_request_interval_survive_restart(self):
        now = [1800000000.0]
        time_fn = lambda: now[0]
        path = self.root / "budget.json"
        cfg, _ = validate_config({"ai_max_requests_per_day": 2, "ai_max_requests_per_session": 1})
        first, second = str(uuid4()), str(uuid4())
        budget = Budget(path, time_fn)
        budget.reserve(first, cfg)
        budget = Budget(path, time_fn)
        with self.assertRaisesRegex(Fault, "session_limit"):
            budget.reserve(first, cfg)
        budget.reserve(second, cfg)
        with self.assertRaisesRegex(Fault, "daily_limit"):
            Budget(path, time_fn).reserve(str(uuid4()), cfg)
        now[0] += 86400
        third = str(uuid4())
        budget.reserve(third, {**cfg, "ai_max_requests_per_session": 5})
        with self.assertRaisesRegex(Fault, "rate_limit"):
            budget.reserve(third, {**cfg, "ai_max_requests_per_session": 5})
        path.write_text("corrupt")
        with self.assertRaisesRegex(Fault, "budget_state"):
            Budget(path, time_fn).reserve(str(uuid4()), cfg)

    def test_config_limits_defaults_last_good_and_restart(self):
        cfg = Config(self.root / "config.json", {"THUNDERCAT_DAILY_LIMIT": "7"})
        cfg.apply({"ai_max_requests_per_day": 2000, "ai_enabled": "FALSE", "ai_timeout_seconds": "8",
                   "analytics_batch_size": "4", "unknown": "untrusted"})
        self.assertEqual(cfg.view()["ai_max_requests_per_day"], 7)
        self.assertFalse(cfg.view()["ai_enabled"])
        self.assertNotIn("unknown", cfg.view())
        cfg.apply({"ai_timeout_seconds": "not-a-number", "analytics_batch_size": 8})
        self.assertIn("ai_timeout_seconds", cfg.warnings)
        self.assertEqual(Config(cfg.path, {}).view()["ai_timeout_seconds"], 8)
        self.assertEqual(Config(cfg.path, {}).view()["analytics_batch_size"], 8)

    def test_queue_batch_retry_reload_and_coalescing(self):
        cfg = Config(self.root / "config.json", {})
        gateway = Fake()
        stamp = now_iso()
        sid = str(uuid4())
        payload = telemetry(sid)
        payload["session"]["started_at"] = stamp
        payload["session"]["last_activity_at"] = stamp
        row = frontend_rows(payload, cfg.view())[0]
        t = [time.time()]
        path = self.root / "outbox.json"
        queue = Outbox(path, gateway, cfg, lambda: t[0])
        queue.append([row, row, ("Errors", error_row("test", "frontend", sid))])
        self.assertEqual(queue.metrics()["pending"], 2)
        gateway.failure = "sheets_network"
        queue.flush()
        queue.flush()
        self.assertEqual(len(gateway.calls), 1)
        self.assertEqual(queue.metrics()["pending"], 2)
        gateway.failure = None
        t[0] += 16
        queue = Outbox(path, gateway, cfg, lambda: t[0])
        queue.flush()
        self.assertEqual(queue.metrics()["sent"], 2)
        self.assertEqual(queue.metrics()["pending"], 0)
        t[0] += 200
        queue.expire_sessions()
        queue.flush()
        expired = gateway.calls[-1][1]["items"][0]["row"]
        self.assertEqual(expired["status"], "local_test_idle_estimate")
        self.assertEqual(expired["ended_at"], "")

    def test_atomic_json_retries_a_windows_sharing_collision(self):
        path = self.root / "atomic.json"
        collision = PermissionError("sharing violation")
        collision.winerror = 32
        from os import replace as real_replace
        attempts = 0

        def replace_once(source, target):
            nonlocal attempts
            attempts += 1
            if attempts == 1:
                raise collision
            real_replace(source, target)

        with patch("backend.config.os.replace", side_effect=replace_once):
            atomic_json(path, {"ok": True})
        self.assertEqual(attempts, 2)
        self.assertEqual(json.loads(path.read_text()), {"ok": True})
        self.assertEqual(list(self.root.iterdir()), [path])

    def test_telemetry_failure_rolls_back_event_and_ai_outcome_until_retry(self):
        service = Service({}, self.root, MockGiga(), Fake())
        request = context()
        result = service.decision(request)
        rid = result["request_id"]
        event = {"id": str(uuid4()), "at": now_iso(), "kind": "ai_applied",
                 "data": {"request_id": rid, "cat_action": "watch", "decision_source": "mock"}}
        payload = telemetry(request["session_id"], events=[event])
        with patch("backend.analytics.atomic_json", side_effect=OSError("temporary storage failure")):
            with self.assertRaisesRegex(Fault, "telemetry_storage"):
                service.telemetry(payload)
        self.assertEqual(service.outbox.data["requests"][rid]["status"], "ok")
        self.assertNotIn("Events:" + event["id"], service.outbox.data["queue"])
        service.telemetry(payload)
        saved = json.loads(service.outbox.path.read_text(encoding="utf-8"))
        self.assertEqual(saved["requests"][rid]["status"], "applied")
        self.assertIn("Events:" + event["id"], saved["queue"])

    def test_outbox_does_not_drop_newer_upsert_during_send(self):
        cfg = Config(self.root / "config.json", {})
        gateway = Fake()
        queue = Outbox(self.root / "outbox.json", gateway, cfg)
        sid = str(uuid4())
        data = telemetry(sid)
        queue.append(frontend_rows(data, cfg.view()))
        def update(action, **data_sent):
            data["session"]["interactions_count"] = 6
            queue.append(frontend_rows(data, cfg.view()))
            return {"accepted": 1}
        gateway.request = update
        queue.flush()
        self.assertEqual(queue.metrics()["pending"], 1)
        remaining = next(iter(queue.data["queue"].values()))["row"]
        self.assertEqual(remaining["interactions_count"], 6)


class Integration(TemporaryCase):
    def test_service_validated_reply_and_rejected_application_are_correlated(self):
        gateway = Fake()
        service = Service({}, self.root, MockGiga(), gateway)
        service.refresh_config()
        request = context()
        response = service.decision(request)
        self.assertTrue(response["ok"])
        rid = response["request_id"]
        self.assertEqual(response["stats"]["session"], 1)
        event = {"id": str(uuid4()), "at": now_iso(), "kind": "ai_rejected",
                 "data": {"request_id": rid, "reason": "stale", "decision_source": "fallback"}}
        service.telemetry(telemetry(request["session_id"], events=[event]))
        item = service.outbox.data["requests"][rid]
        self.assertEqual((item["status"], item["fallback_reason"]), ("rejected", "stale"))
        service.outbox.flush()
        names = {item["table"] for item in gateway.calls[-1][1]["items"]}
        self.assertTrue({"Sessions", "Events", "AI_Requests"} <= names)

    def test_api_failures_timeout_and_invalid_json_fall_back_without_leaking(self):
        for error in ("auth", "timeout", "invalid_json"):
            with self.subTest(error=error):
                class Fail(MockGiga):
                    secrets = ("test-global-secret",)
                    def complete(self, *_):
                        if error == "invalid_json":
                            return "test-global-secret", {}
                        raise Fault(error)
                service = Service({}, self.root / error, Fail(), Fake())
                result = service.decision(context())
                self.assertFalse(result["ok"])
                self.assertEqual(result["error"], error)
                persisted = (service.runtime / "outbox.json").read_text()
                self.assertNotIn("test-global-secret", persisted)
                self.assertIn('"response_raw":""', persisted)
                with self.assertRaisesRegex(Fault, "provider_backoff"):
                    service.decision(context())

    def test_http_origin_size_status_health_and_operational_fault(self):
        service = Service({}, self.root, MockGiga(), Fake())
        server = create_server(0, service, {"http://127.0.0.1:5173"})
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_port}"
        with urllib.request.urlopen(base + "/api/health", timeout=2) as response:
            self.assertEqual(json.load(response)["backend"], "thundercat")
        with urllib.request.urlopen(base + "/api/status", timeout=2) as response:
            self.assertEqual(json.load(response)["ai"]["provider"], "mock")
        for headers, body, expected in (
                ({"Origin": "https://foreign.example", "Content-Type": "application/json"}, b"{}", 403),
                ({"Host": "foreign.example", "Content-Type": "application/json"}, b"{}", 403),
                ({"Content-Type": "application/json"}, b"a" * 8200, 400)):
            query = urllib.request.Request(base + "/api/decision", data=body, headers=headers)
            with self.assertRaises(urllib.error.HTTPError) as info:
                urllib.request.urlopen(query, timeout=2)
            info.exception.close()
            self.assertEqual(info.exception.code, expected)
        query = urllib.request.Request(base + "/api/decision", data=json.dumps(context()).encode(),
                                       headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(query, timeout=2) as response:
            self.assertTrue(json.load(response)["ok"])

