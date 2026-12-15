import json
import logging
import threading
import time
from datetime import datetime, timezone
from uuid import uuid4

from .config import atomic_json, now_iso
from .contracts import CAT_STATES, NEEDS, VISITOR, Fault, check, finite, uuid_string, valid_caption


TABLE_IDS = {"Sessions": "session_id", "Events": "event_id", "AI_Requests": "request_id",
             "Gramapuma": "visit_id", "Errors": "error_id"}
EVENTS = {"session_start", "session_duration", "interaction", "reaction", "state", "weather",
          "storm_start", "storm_end", "meal_start", "meal_end", "guard_start", "guard_line", "guard_end",
          "cat_startled", "diagnostic", "error", "reset", "ai_applied", "ai_rejected",
          "ai_fallback", "ai_recovered", "ai_requested"}
SOURCES = {"scripted", "gigachat", "fallback", "debug", "mock"}
CODE = frozenset("abcdefghijklmnopqrstuvwxyz0123456789_-")
APP_VERSION = "1.0.0-rc.1"


def public_fields(data):
    def fields(item, names):
        check(isinstance(item, dict) and item.keys() <= set(names.split()), "telemetry_schema")

    fields(data.get("session"), "started_at last_activity_at ended_at duration_seconds language device_type "
           "viewport_width viewport_height interactions_count ai_requests_count storm_count gramapuma_count")
    for key, limit in (("events", 50), ("visits", 20)):
        check(isinstance(data.get(key), list) and len(data[key]) <= limit, "telemetry_schema")
    for event in data["events"]:
        fields(event, "id at session kind data cat_state weather state")
        check(event.get("session") == data.get("session_id"), "telemetry_schema")
        fields(event.get("state"), " ".join(NEEDS))
        fields(event.get("data"), "source action animation direction weather line reason cause reaction object "
               "request_id decision_source cat_action target caption from to seconds irritation forced x y code asset")
        check(all(type(v) in (bool, int, float, str) for v in event["data"].values()), "telemetry_schema")
    for visit in data["visits"]:
        fields(visit, "visit_id started_at ended_at duration_seconds trigger_type phrase language cat_state_before "
               "cat_reaction irritation_before irritation_after storm_triggered status")


def production_row(row):
    result = row.copy()
    for field in ("status", "event_source"):
        if field in result:
            result[field] = result[field].removeprefix("local_test_")
    if result.get("source") == "local_test":
        result["source"] = "production"
    for field in ("details_json", "context_json"):
        if field in result:
            data = json.loads(result[field])
            data.pop("local_test", None)
            result[field] = serialize(data)
    return result


def text_code(value, limit=60):
    return value if isinstance(value, str) and 0 < len(value) <= limit and set(value) <= CODE else ""


def parse_time(value):
    if not isinstance(value, str) or len(value) > 30:
        raise Fault("timestamp")
    try:
        dt = datetime.fromisoformat(value)
        if dt.tzinfo is None:
            raise ValueError
        return dt.astimezone(timezone.utc)
    except (ValueError, OverflowError):
        raise Fault("timestamp") from None


def timestamp(value):
    return parse_time(value).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def serialize(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def value_in(value, valid, default=""):
    return value if isinstance(value, str) and value in valid else default


def integer(value, lo=0, hi=10**7):
    return int(value) if finite(value, lo, hi) else 0


def session_row(sid, s):
    check(isinstance(s, dict), "session_schema")
    start = timestamp(s.get("started_at"))
    activity = timestamp(s.get("last_activity_at"))
    check(activity >= start, "session_schema")
    ended = timestamp(s["ended_at"]) if s.get("ended_at") else ""
    check(not ended or ended >= start, "session_schema")
    result = {"session_id": sid, "started_at": start, "last_activity_at": activity, "ended_at": ended,
              "duration_seconds": min(integer(s.get("duration_seconds")), int((parse_time(activity) - parse_time(start)).total_seconds()) + 1),
              "language": value_in(s.get("language"), ("ru", "en"), "ru"),
              "device_type": value_in(s.get("device_type"), ("desktop", "mobile"), "desktop"),
              "viewport_width": integer(s.get("viewport_width"), 1, 16000),
              "viewport_height": integer(s.get("viewport_height"), 1, 16000),
              "app_version": APP_VERSION, "status": "local_test_ended" if ended else "local_test_active"}
    for key in ("interactions_count", "ai_requests_count", "storm_count", "gramapuma_count"):
        result[key] = integer(s.get(key))
    return result


def frontend_rows(data, cfg):
    check(isinstance(data, dict) and set(data) == {"session_id", "session", "events", "visits"}, "telemetry_schema")
    sid = data["session_id"]
    check(uuid_string(sid), "telemetry_schema")
    check(isinstance(data["events"], list) and len(data["events"]) <= 50
          and isinstance(data["visits"], list) and len(data["visits"]) <= 20, "telemetry_schema")
    rows = [("Sessions", session_row(sid, data["session"]))]
    for event in data["events"]:
        check(isinstance(event, dict) and uuid_string(event.get("id")) and
              isinstance(event.get("kind"), str) and event["kind"] in EVENTS, "telemetry_schema")
        kind = event["kind"]
        detail = event.get("data")
        check(isinstance(detail, dict), "telemetry_schema")
        source = value_in(detail.get("decision_source"), SOURCES, "scripted")
        if (kind == "diagnostic" or source == "debug") and not cfg["analytics_debug_enabled"]:
            continue
        ts = timestamp(event.get("at"))
        safe_details = {"local_test": True}
        for key in ("reason", "code", "action", "source", "cause", "reaction", "object", "weather"):
            if code := text_code(detail.get(key)):
                safe_details[key] = code
        rid = detail.get("request_id")
        if uuid_string(rid):
            safe_details["request_id"] = rid
        state = event.get("state")
        row = {"event_id": event["id"], "timestamp": ts, "session_id": sid, "event_type": kind,
               "event_source": "local_test_" + source, "user_action": value_in(detail.get("action"), VISITOR),
               "cat_action": value_in(detail.get("cat_action", detail.get("reaction")), CAT_STATES),
               "previous_state": value_in(detail.get("from"), CAT_STATES),
               "current_state": value_in(event.get("cat_state"), CAT_STATES),
               "weather": value_in(event.get("weather"), ("calm", "low", "storm")),
               "target_object": value_in(detail.get("target", detail.get("object")),
                                         ("bed", "bowl", "box", "toy", "plant", "butterfly", "view")),
               "decision_source": source, "details_json": serialize(safe_details)}
        if isinstance(state, dict):
            for key in NEEDS:
                if finite(state.get(key), 0, 100):
                    row["playfulness" if key == "play" else key] = round(state[key], 1)
        if kind == "ai_applied" and valid_caption(detail.get("caption")):
            row["caption"] = detail["caption"]
        rows.append(("Events", row))
        if kind == "error":
            code = text_code(detail.get("code")) or "frontend"
            rows.append(("Errors", error_row(code, "frontend", sid, rid if uuid_string(rid) else "",
                                             error_id=event["id"], timestamp_value=ts)))
    for visit in data["visits"]:
        check(isinstance(visit, dict) and uuid_string(visit.get("visit_id")), "telemetry_schema")
        sanitized = {
            "visit_id": visit["visit_id"], "session_id": sid, "started_at": timestamp(visit.get("started_at")),
            "ended_at": timestamp(visit["ended_at"]) if visit.get("ended_at") else "",
            "duration_seconds": integer(visit.get("duration_seconds")),
            "trigger_type": value_in(visit.get("trigger_type"), ("random", "secret", "debug")),
            "phrase": visit["phrase"] if valid_caption(visit.get("phrase")) else "",
            "language": value_in(visit.get("language"), ("ru", "en"), "ru"),
            "cat_state_before": value_in(visit.get("cat_state_before"), CAT_STATES),
            "cat_reaction": value_in(visit.get("cat_reaction"), CAT_STATES),
            "irritation_before": integer(visit.get("irritation_before"), 0, 100),
            "irritation_after": integer(visit.get("irritation_after"), 0, 100),
            "storm_triggered": visit.get("storm_triggered") is True,
            "status": "local_test_" + value_in(visit.get("status"), ("active", "complete", "cancelled"), "active"),
        }
        if sanitized["trigger_type"] == "debug" and not cfg["analytics_debug_enabled"]:
            continue
        check(not sanitized["ended_at"] or sanitized["ended_at"] >= sanitized["started_at"], "telemetry_schema")
        rows.append(("Gramapuma", sanitized))
    return rows


def error_row(code, component, sid="", rid="", error_id=None, timestamp_value=None):
    return {"error_id": error_id or str(uuid4()), "timestamp": timestamp_value or now_iso(),
            "session_id": sid, "request_id": rid, "source": "local_test", "component": component,
            "severity": "warn", "error_code": code, "error_message": code,
            "context_json": '{"local_test":true}', "fallback_used": component in {"gigachat", "validation"},
            "app_version": APP_VERSION}


class Outbox:
    MAX_ROWS = 1200
    MAX_ATTEMPTS = 8

    def __init__(self, path, gateway, config, clock=time.time):
        self.test = True
        self.path, self.gateway, self.config, self.clock = path, gateway, config, clock
        self.lock = threading.RLock()
        self.worker = threading.Lock()
        self.data = {"queue": {}, "sessions": {}, "requests": {}, "sent": 0, "errors": 0, "dropped": 0, "last_send": None}
        self.status = "unconfigured" if not gateway.enabled else "unchecked"
        self.next_retry = 0
        self.failure_streak = 0
        try:
            saved = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(saved, dict) and all(isinstance(saved.get(k), dict) for k in ('queue', 'sessions')):
                self.data.update({key: saved[key] for key in self.data if key in saved})
        except (OSError, ValueError, TypeError):
            pass

    def _accept(self, table, row):
        key = table + ":" + row[TABLE_IDS[table]]
        queue = self.data["queue"]
        existing = queue.get(key, {}).get("row")
        if table == "Sessions":
            sid = row["session_id"]
            old = self.data["sessions"].get(sid)
            if old and (row["last_activity_at"] < old["last_activity_at"] or
                        (old["ended_at"] and not row["ended_at"])):
                return
            self.data["sessions"][sid] = row
        elif existing and (table not in {"Gramapuma", "AI_Requests"} or (existing.get("ended_at") and not row.get("ended_at"))):
            return
        queue[key] = {"table": table, "row": row, "attempts": 0, "version": str(uuid4())}
        if len(queue) > self.MAX_ROWS:
            queue.pop(next(iter(queue)))
            self.data["dropped"] += 1

    def append(self, rows, secrets=(), *, events=(), session_id=''):
        if not self.config.view()["analytics_enabled"]:
            return
        with self.lock:
            previous = self.data
            self.data = {**previous, **{key: previous[key].copy() for key in ('queue', 'sessions', 'requests')}}
            try:
                self._append_rows(rows, secrets)
                self._apply_outcomes(events, session_id)
                atomic_json(self.path, self.data)
            except OSError:
                self.data = previous
                raise

    def _append_rows(self, rows, secrets):
        # Environment values are filtered before they leave the backend or enter disk state.
        for table, row in rows:
            if not self.test:
                row = production_row(row)
            row = {key: (value if not isinstance(value, str) or not any(s and s in value for s in secrets)
                         else "[redacted]") for key, value in row.items()}
            row = {k: "'" + v if isinstance(v, str) and v.lstrip().startswith(("=", "+", "-", "@")) else v
                   for k, v in row.items()}
            if table == 'AI_Requests':
                requests = self.data['requests']
                requests[row['request_id']] = row
                while len(requests) > 240:
                    requests.pop(next(iter(requests)))
            self._accept(table, row)
        sessions = self.data["sessions"]
        while len(sessions) > 256:
            sessions.pop(next(iter(sessions)))

    def _apply_outcomes(self, events, sid):
        for event in events:
            kind = event.get('kind')
            if kind not in ('ai_applied', 'ai_rejected'):
                continue
            detail = event['data']
            rid = detail.get('request_id')
            if not uuid_string(rid):
                continue
            row = self.data['requests'].get(rid)
            if not row or row['session_id'] != sid or row['status'] != 'ok':
                continue
            outcome = 'applied' if kind == 'ai_applied' else 'rejected'
            reason = value_in(detail.get('reason'), ('stale', 'incompatible', 'hidden', 'new_interaction',
                                                     'guard_start', 'cat_startled', 'reset', 'disabled', 'weather', 'diagnostic'), 'incompatible')
            updated = {**row, 'status': outcome, 'fallback_reason': reason if outcome == 'rejected' else ''}
            self.data['requests'][rid] = updated
            self._accept('AI_Requests', updated)

    def expire_sessions(self):
        with self.lock:
            limit = self.config.view()["analytics_heartbeat_seconds"] * 3
            changed = False
            for row in list(self.data["sessions"].values()):
                if row["status"] in ("active", "local_test_active") and self.clock() - parse_time(row["last_activity_at"]).timestamp() > limit:
                    self._accept("Sessions", {**row, "status": row["status"].removesuffix("active") + "idle_estimate"})
                    changed = True
            if changed:
                atomic_json(self.path, self.data)

    def flush(self):
        if not self.gateway.enabled or not self.config.view()["analytics_enabled"] or not self.worker.acquire(False):
            return
        try:
            with self.lock:
                if self.clock() < self.next_retry:
                    return
                size = self.config.view()["analytics_batch_size"]
                batch = list(self.data["queue"].items())[:size]
            if not batch:
                return
            items = [{"table": item["table"], "row": item["row"]} for _, item in batch]
            try:
                reply = self.gateway.request("write_batch", items=items)
                check(isinstance(reply, dict) and reply.get("accepted") == len(items), "sheets_ack")
                error = None
            except Fault as failure:
                error = failure.code
            with self.lock:
                if error:
                    self.status = error
                    self.failure_streak += 1
                    self.data["errors"] += 1
                    self.next_retry = self.clock() + min(300, 15 * 2 ** min(5, self.failure_streak - 1))
                    logging.warning("analytics_write_failed:%s", error)
                else:
                    self.status = "connected"
                    self.failure_streak = 0
                    self.next_retry = 0
                    self.data["sent"] += len(items)
                    self.data["last_send"] = now_iso()
                for key, item in batch:
                    current = self.data["queue"].get(key)
                    if not current or current["version"] != item["version"]:
                        continue
                    if error:
                        current["attempts"] += 1
                        if current["attempts"] < self.MAX_ATTEMPTS:
                            continue
                        self.data["dropped"] += 1
                    self.data["queue"].pop(key)
                atomic_json(self.path, self.data)
        finally:
            self.worker.release()

    def metrics(self):
        with self.lock:
            return {"status": self.status, "pending": len(self.data["queue"]), "sent": self.data["sent"],
                    "errors": self.data["errors"], "dropped": self.data["dropped"],
                    "last_send": self.data["last_send"], "retry_seconds": max(0, round(self.next_retry - self.clock()))}

