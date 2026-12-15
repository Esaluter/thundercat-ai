import http.client
import json
import tempfile
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4
from unittest.mock import patch
import urllib.error

from backend.config import DEFAULTS, now_iso
from backend.contracts import Fault
from backend.providers import Transport
from backend.server import create_server
from backend.service import Budget, Service, MockGiga
from backend.tests.test_backend import Fake, context, telemetry


class Public(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.gateway = Fake()
        self.gateway.values = DEFAULTS.copy()
        self.service = Service({"THUNDERCAT_PUBLIC": "1", "THUNDERCAT_STAGE": "production"},
                               self.root, MockGiga(), self.gateway)
        self.sid = str(uuid4())

    def test_parallel_rotation_restart(self):
        path = self.root / "budget.json"
        budget = Budget(path, shared=True)

        def attempt(_):
            try:
                budget.reserve(str(uuid4()), DEFAULTS)
                return 1
            except Fault as e:
                self.assertEqual(e.code, "rate_limit")
                return 0

        with ThreadPoolExecutor(8) as pool:
            self.assertEqual(sum(pool.map(attempt, range(32))), 1)
        loaded = Budget(path, shared=True)
        self.assertEqual(loaded.metrics(self.sid, DEFAULTS)["daily"], 1)
        with self.assertRaisesRegex(Fault, "rate_limit"):
            loaded.reserve(self.sid, DEFAULTS)
        path.write_text("{}", encoding="utf8")
        with self.assertRaisesRegex(Fault, "budget_state"):
            Budget(path, shared=True).reserve(self.sid, DEFAULTS)

    def test_config_and_outcome(self):
        s = self.service
        with self.assertRaisesRegex(Fault, "config_unavailable"):
            s.decision(context())
        self.gateway.values["ai_max_requests_per_day"] = 999
        s.refresh_config()
        with self.assertRaisesRegex(Fault, "config_unavailable"):
            s.decision(context())
        self.gateway.values = DEFAULTS.copy()
        s.refresh_config()
        rid = s.decision(context(self.sid))["request_id"]
        event = dict(id=str(uuid4()), session=self.sid, kind="ai_rejected", at=now_iso(), state={},
                     data=dict(request_id=rid, reason="stale", decision_source="fallback"))
        payload = telemetry(self.sid, events=[event])
        s.telemetry(payload)
        s.telemetry(payload)
        self.assertEqual(s.outbox.metrics()["pending"], 3)
        self.assertEqual(s.outbox.data["requests"][rid]["status"], "rejected")
        self.assertEqual(s.outbox.data["sessions"][self.sid]["status"], "active")
        self.assertNotIn("local_test_", json.dumps(s.outbox.data))
        event["data"]["prompt"] = "forbidden"
        with self.assertRaisesRegex(Fault, "telemetry_schema"):
            s.telemetry(payload)

    def test_http(self):
        origin = "https://esaluter.github.io"
        server = create_server(0, self.service, {origin}, public=True)
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)

        def call(path, method="POST", source=origin, data="{}"):
            conn = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=3)
            conn.request(method, "/api/" + path, data, {"Origin": source, "Content-Type": "application/json",
                                                        "X-Forwarded-For": str(uuid4())})
            response = conn.getresponse()
            response.read()
            conn.close()
            return response.status, response.getheader("Access-Control-Allow-Origin")

        self.assertEqual(call("decision", "OPTIONS"), (204, origin))
        self.assertEqual(call("health", "GET", origin + ".invalid"), (403, None))
        self.assertEqual(call("control/flush")[0], 404)
        self.assertEqual(call("decision", data="x" * 8193)[0], 400)
        for _ in range(30):
            self.assertEqual(call("telemetry")[0], 400)
        self.assertEqual(call("telemetry")[0], 429)

    def test_batch_limits(self):
        with create_server(0, self.service, set()) as server:
            self.assertTrue(server.admit_batch(self.sid, 50))
            self.assertFalse(server.admit_batch(self.sid, 1))
            for size in [50, 50, 30]:
                self.assertTrue(server.admit_batch(str(uuid4()), size))
            self.assertFalse(server.admit_batch(str(uuid4()), 1))

    def test_network_status(self):
        transport = Transport()
        for code, reason in [(401, "auth"), (429, "provider_rate_limit"), (503, "provider_http")]:
            exc = urllib.error.HTTPError("https://invalid.test", code, "", {}, None)
            with patch.object(transport.opener, "open", side_effect=exc), self.assertRaisesRegex(Fault, reason):
                transport.post("https://invalid.test", b"", {})

    def test_formula(self):
        s = self.service
        s.record([("Errors", {"error_id": self.sid, "error_message": "=1+1"})])
        row = next(iter(s.outbox.data["queue"].values()))["row"]
        self.assertEqual(row["error_message"], "'=1+1")
