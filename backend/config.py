import json
import math
import os
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile


ROOT = Path(__file__).resolve().parents[1]
DEFAULTS = {
    "ai_enabled": True, "ai_autonomous_enabled": True, "ai_reactions_enabled": True,
    "ai_min_interval_seconds": 30, "ai_autonomous_interval_min": 60, "ai_autonomous_interval_max": 120,
    "ai_max_requests_per_session": 30, "ai_max_requests_per_day": 200, "ai_timeout_seconds": 10,
    "ai_temperature": .7, "ai_max_output_tokens": 300, "ai_fallback_enabled": True,
    "gramapuma_enabled": True, "gramapuma_initial_delay_seconds": 180,
    "gramapuma_check_interval_seconds": 60, "gramapuma_probability": .03,
    "gramapuma_cooldown_seconds": 1200, "gramapuma_voice_enabled": True,
    "analytics_enabled": True, "analytics_flush_interval_seconds": 30, "analytics_batch_size": 50,
    "analytics_heartbeat_seconds": 60, "analytics_debug_enabled": True,
}
RANGES = {
    "ai_min_interval_seconds": (30, 600), "ai_autonomous_interval_min": (60, 120),
    "ai_autonomous_interval_max": (60, 120), "ai_max_requests_per_session": (1, 30),
    "ai_max_requests_per_day": (1, 200), "ai_timeout_seconds": (1, 10),
    "ai_temperature": (0, 1), "ai_max_output_tokens": (80, 300),
    "gramapuma_initial_delay_seconds": (0, 7200), "gramapuma_check_interval_seconds": (15, 900),
    "gramapuma_probability": (0, 1), "gramapuma_cooldown_seconds": (0, 86400),
    "analytics_flush_interval_seconds": (10, 180), "analytics_batch_size": (1, 50),
    "analytics_heartbeat_seconds": (30, 300),
}
LIMIT_KEYS = {
    "ai_max_requests_per_session": "THUNDERCAT_SESSION_LIMIT",
    "ai_max_requests_per_day": "THUNDERCAT_DAILY_LIMIT",
    "ai_timeout_seconds": "THUNDERCAT_TIMEOUT_CAP",
    "ai_max_output_tokens": "THUNDERCAT_OUTPUT_CAP",
}


def now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def read_env(path):
    if not path.is_file():
        return {}
    values = {}
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        if "=" not in line or line.lstrip().startswith("#"):
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip().strip('"').strip("'")
    return values


SECRET_KEYS = ('GIGACHAT_AUTH_KEY', 'THUNDERCAT_SHEETS_SECRET')


def environment():
    local = read_env(ROOT / ".env")
    secret_file = os.environ.get('THUNDERCAT_SECRET_FILE') or local.get('THUNDERCAT_SECRET_FILE')
    private = read_env(Path(secret_file).expanduser()) if secret_file else {}
    return {**local, **{key: private[key] for key in SECRET_KEYS if key in private}, **os.environ}


def atomic_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as f:
        temporary = Path(f.name)
        try:
            json.dump(data, f, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
        except BaseException:
            f.close()
            temporary.unlink(missing_ok=True)
            raise
    try:
        for attempt in range(5):
            try:
                os.replace(temporary, path)
                break
            except PermissionError as error:
                if attempt == 4 or getattr(error, 'winerror', None) not in (5, 32, 33):
                    raise
                time.sleep(.025 * (attempt + 1))
    finally:
        temporary.unlink(missing_ok=True)


def validate_config(data, caps=None):
    if not isinstance(data, dict):
        raise ValueError("invalid_config")
    result = DEFAULTS.copy()
    warnings = []
    for key, default in DEFAULTS.items():
        if key not in data:
            continue
        value = data[key]
        if isinstance(default, bool):
            text = str(value).strip().lower()
            if text in {"true", "false"}:
                result[key] = text == "true"
            else:
                warnings.append(key)
            continue
        try:
            if isinstance(value, bool):
                raise ValueError
            value = float(value)
            if not math.isfinite(value) or (type(default) is int and not value.is_integer()):
                raise ValueError
            low, high = RANGES[key]
            result[key] = type(default)(max(low, min(high, value)))
            if not low <= value <= high:
                warnings.append(key)
        except (TypeError, ValueError):
            warnings.append(key)
    if result["ai_autonomous_interval_min"] > result["ai_autonomous_interval_max"]:
        result["ai_autonomous_interval_min"], result["ai_autonomous_interval_max"] = 60, 120
        warnings.append("ai_autonomous_interval")
    for key, cap in (caps or {}).items():
        result[key] = min(cap, result[key])
    return result, warnings


class Config:
    def __init__(self, path, env):
        self.path = path
        self.lock = threading.RLock()
        self.updated = None
        cap_values = {key: env[name] for key, name in LIMIT_KEYS.items() if name in env}
        caps, _ = validate_config(cap_values)
        self.caps = {key: caps[key] for key in LIMIT_KEYS}
        self.data, self.warnings = validate_config({}, self.caps)
        try:
            cache = json.loads(path.read_text(encoding="utf-8"))
            self.data, self.warnings = validate_config(cache["values"], self.caps)
            self.updated = cache["updated"]
        except (OSError, ValueError, TypeError, KeyError):
            pass

    def apply(self, raw):
        with self.lock:
            validated, warnings = validate_config(raw, self.caps)
            # A mistyped field retains its last valid value; hard bounds always win.
            for key in warnings:
                if key in self.data and key in raw:
                    _, invalid_default = validate_config({key: raw[key]}, self.caps)
                    if invalid_default and validated[key] == DEFAULTS[key]:
                        validated[key] = self.data[key]
            if validated["ai_autonomous_interval_min"] > validated["ai_autonomous_interval_max"]:
                for key in ("ai_autonomous_interval_min", "ai_autonomous_interval_max"):
                    validated[key] = self.data[key]
            updated = now_iso()
            atomic_json(self.path, {"updated": updated, "values": validated})
            self.data, self.warnings, self.updated = validated, warnings, updated

    def view(self):
        with self.lock:
            return self.data.copy()

