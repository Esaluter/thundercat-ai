import json
import math
import re
import unicodedata
from uuid import UUID


ACTIONS = {
    "wander": [None], "watch": ["view"], "rest": [None, "bed"], "nap": ["bed"],
    "groom": [None], "roll": [None], "inspect": ["box", "plant", "toy", "butterfly"],
    "eat": ["bowl"], "hunt": ["butterfly", "toy"], "zoom": [None], "ignore": [None],
    "hiss": [None], "settle": [None], "purr": [None],
}
CAT_STATES = set(ACTIONS) | {"idle", "call", "surprise", "scared", "rage", "manual", "wake"}
NEEDS = ("energy", "hunger", "mood", "curiosity", "irritation", "play")
VISITOR = {"call", "pet", "feed", "play", "show", "tease", "leave"}
TRIGGERS = {"session_start", "autonomous", "user_interaction", "diagnostic"}
EMOTIONS = {"calm", "curious", "sleepy", "pleased", "annoyed", "playful"}
KEYS = {"action", "target", "emotion", "duration_seconds", "caption_ru", "caption_en"}
UNSAFE_CAPTION = re.compile(r"https?://|www\.|bearer\s|authorization|api[_ -]?key|access[_ -]?token", re.I)


class Fault(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def strict_json(text):
    def pairs(fields):
        obj = {}
        for key, value in fields:
            if key in obj:
                raise ValueError("duplicate_key")
            obj[key] = value
        return obj

    def constant(_):
        raise ValueError("non_finite")

    return json.loads(text, object_pairs_hook=pairs, parse_constant=constant)


def uuid_string(value):
    try:
        return isinstance(value, str) and len(value) == 36 and str(UUID(value)) == value
    except ValueError:
        return False


def finite(value, lo, hi):
    return type(value) in (int, float) and lo <= value <= hi and math.isfinite(value)


def check(condition, code):
    if not condition:
        raise Fault(code)


def context_from(data):
    check(isinstance(data, dict), "invalid_context")
    check(set(data) == {"session_id", "trigger", "language", "state", "current_action", "weather",
                       "food", "recent_interactions", "recent_actions", "available_actions", "guard_recent"},
          "invalid_context")
    check(uuid_string(data["session_id"]), "invalid_context")
    check(isinstance(data["trigger"], str) and data["trigger"] in TRIGGERS, "invalid_context")
    check(data["language"] in ("ru", "en") and data["weather"] in ("calm", "low", "storm"), "invalid_context")
    check(isinstance(data["current_action"], str) and data["current_action"] in CAT_STATES, "invalid_context")
    check(type(data["food"]) is bool and type(data["guard_recent"]) is bool, "invalid_context")
    state = data["state"]
    check(isinstance(state, dict) and set(state) == set(NEEDS)
          and all(finite(value, 0, 100) for value in state.values()), "invalid_context")
    for key, allowed in (("recent_interactions", VISITOR), ("recent_actions", CAT_STATES),
                         ("available_actions", ACTIONS)):
        values = data[key]
        check(isinstance(values, list) and len(values) <= (len(ACTIONS) if key == "available_actions" else 6)
              and all(isinstance(x, str) and x in allowed for x in values), "invalid_context")
    allowed = {}
    for action, targets in ACTIONS.items():
        if action not in data["available_actions"]:
            continue
        if action == "eat" and not data["food"]:
            continue
        if action == "hiss" and state["irritation"] < 45:
            continue
        if action in {"hunt", "zoom"} and (state["energy"] < 25 or data["weather"] == "storm"):
            continue
        if data["weather"] == "storm" and action not in {"settle", "rest", "watch", "nap"}:
            continue
        if state["energy"] < 24 and action not in {"settle", "rest", "watch", "nap", "eat", "ignore"}:
            continue
        allowed[action] = targets
    check(bool(allowed), "no_available_action")
    context = {key: data[key] for key in ("trigger", "language", "current_action", "weather",
                                         "recent_interactions", "recent_actions", "guard_recent")}
    context["state"] = {key: round(state[key]) for key in NEEDS}
    context["available_actions"] = allowed
    return data["session_id"], context


def valid_caption(value, secrets=()):
    return (isinstance(value, str) and 0 < len(value) <= 120 and value.strip() == value
            and not any(unicodedata.category(c) in {"Cc", "Cf", "Cs"} or c in "<>" for c in value)
            and not UNSAFE_CAPTION.search(value)
            and not any(secret and secret in value for secret in secrets))


def decision_from(content, context, secrets=()):
    check(isinstance(content, str) and len(content.encode("utf-8", errors="replace")) <= 4096, "response_size")
    try:
        data = strict_json(content)
    except (ValueError, RecursionError):
        raise Fault("invalid_json") from None
    check(isinstance(data, dict) and set(data) == KEYS, "invalid_schema")
    check(isinstance(data["action"], str) and data["action"] in context["available_actions"], "invalid_action")
    check(data["target"] in context["available_actions"][data["action"]], "invalid_target")
    check(isinstance(data["emotion"], str) and data["emotion"] in EMOTIONS, "invalid_emotion")
    check(type(data["duration_seconds"]) is int and 3 <= data["duration_seconds"] <= 28, "invalid_duration")
    check(all(valid_caption(data[k], secrets) for k in ("caption_ru", "caption_en")), "invalid_caption")
    return data

