"""A second, independent implementation of Not Just Me's request evaluator, request lifecycle and
audit-chain checker (R8.7, task PL4).

It is written from the specification (spec/procedure.md, spec/requests.md, packages/core's
documented rules), shares no code with packages/core, and uses only the Python standard library. It
must reproduce spec/vectors/evaluate.json, requests.json and audit.json exactly: see
test_vectors.py. Anyone can use it to check what the vault says about a request, or to check a
secret's audit chain, without trusting the vault's own code.

    python3 -m unittest discover impl/python
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

GENESIS = "0" * 64
DAY_MS = 86_400_000
DEFAULT_REQUEST_TTL_S = 72 * 3600
# Places proved by a device kept there, which holds a share.
ANCHORED = ("witnessed", "sensed")
DAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]


# ---- time -----------------------------------------------------------------------------------


def ms(instant: str) -> int:
    """Milliseconds since the epoch of an ISO 8601 instant."""
    parsed = datetime.fromisoformat(instant.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return int(parsed.timestamp() * 1000)


def iso(seconds: int) -> str:
    """An instant in seconds as ISO 8601 with milliseconds, as the evaluator's evidence uses."""
    return datetime.fromtimestamp(seconds, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.000Z")


def local_time(instant: str, tz: str) -> tuple[str, str, int]:
    """Day of the week, date and minute of the day of an instant in a time zone."""
    t = datetime.fromtimestamp(ms(instant) / 1000, tz=timezone.utc).astimezone(ZoneInfo(tz))
    return DAYS[t.weekday()], t.strftime("%Y-%m-%d"), t.hour * 60 + t.minute


def minutes(hhmm: str) -> int:
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def time_ok(time: dict, instant: str) -> bool:
    """Whether an instant satisfies a procedure's time condition."""
    t = ms(instant)
    if time.get("not_before") and t < ms(time["not_before"]):
        return False
    if time.get("not_after") and t > ms(time["not_after"]):
        return False
    day, date, minute = local_time(instant, time["tz"])
    if any(e["date"] == date for e in time.get("exceptions", [])):
        return False
    if "windows" in time:
        return any(day in w["days"] and minutes(w["from"]) <= minute < minutes(w["to"]) for w in time["windows"])
    return True


# ---- the access structure -------------------------------------------------------------------


def holders_needed(node: dict, person: str | None = None) -> tuple:
    """The require tree as (k, children) tuples, with leaves as holder strings."""
    if "all" in node:
        return (len(node["all"]), [holders_needed(c, person) for c in node["all"]])
    if "any" in node:
        return (1, [holders_needed(c, person) for c in node["any"]])
    if "threshold" in node:
        return (node["threshold"], [holders_needed(c, person) for c in node["of"]])
    if "authenticator" in node:
        return f"person:{person}"
    if "agent" in node:
        return f"agent:{node['agent']}"
    if node.get("factors"):
        return holders_needed(node["factors"], node["person"])
    return f"person:{node['person']}"


def tree_of(procedure: dict, with_conditions: bool = True) -> tuple:
    """Every holder that must take part: the vault, the time witness, the anchor, and the people."""
    children: list = ["vault"]
    if with_conditions and procedure.get("time"):
        children.append(f"time:{procedure['time']['witness']}")
    if with_conditions and (procedure.get("place") or {}).get("strength") in ANCHORED:
        children.append(f"place:{procedure['place']['anchor']}")
    children.append(holders_needed(procedure["require"]))
    return (len(children), children)


def satisfied(node, present: set[str]) -> bool:
    """Whether the holders present satisfy a node: a leaf by being present, a group by k children."""
    if isinstance(node, str):
        return node in present
    k, children = node
    return sum(1 for c in children if satisfied(c, present)) >= k


def approval_roster(procedure: dict) -> dict[str, str]:
    """Map IDs to holders and enforce the format boundary for agent approvals."""
    out: dict[str, str] = {}

    def walk(n: dict) -> None:
        for kind in ("person", "agent"):
            if kind in n:
                identity = n[kind]
                holder = f"{kind}:{identity}"
                if out.setdefault(identity, holder) != holder:
                    raise ValueError("conflicting approver kind")
        for c in n.get("all") or n.get("any") or n.get("of") or []:
            walk(c)

    walk(procedure["require"])
    agents = {holder for holder in out.values() if holder.startswith("agent:")}
    if agents and procedure.get("format") != "notjustme-procedure/2":
        raise ValueError("agent approvals require procedure format 2")
    if agents and satisfied(holders_needed(procedure["require"]), agents):
        raise ValueError("every approval path needs at least one person")
    if out.get((procedure.get("liveness") or {}).get("person")) in agents:
        raise ValueError("an agent cannot satisfy a check-in")
    return out


# ---- evaluation -----------------------------------------------------------------------------


def evaluate(procedure: dict, evidence: dict) -> dict:
    """Evaluates a request: {ok, failures: [{requirement, code}], approved}."""
    failures: list[dict] = []

    def fail(requirement: str, code: str) -> None:
        failures.append({"requirement": requirement, "code": code})

    now = ms(evidence["now"])
    opened = ms(evidence["opened_at"])
    time = procedure.get("time")

    # Each person's latest answer within the request's lifetime counts once.
    latest: dict[str, dict] = {}
    for a in evidence.get("approvals") or []:
        at = ms(a["at"])
        if at < opened or at > now:
            continue
        if a["person"] not in latest or ms(latest[a["person"]]["at"]) <= at:
            latest[a["person"]] = a
    approved: list[str] = []
    denied: list[str] = []
    for person, a in latest.items():
        if a["answer"] == "deny":
            denied.append(person)
            continue
        if person == evidence["requester"] and not procedure.get("self_approval"):
            continue
        if time and time.get("applies_to") != "release" and not time_ok(time, a["at"]):
            fail("time", "approval_outside_time")
            continue
        approved.append(person)

    roster = approval_roster(procedure)
    approval_holders = [roster.get(p, f"person:{p}") for p in approved]
    holders = list(approval_holders)
    if time:
        if time_ok(time, evidence["now"]):
            holders.append(f"time:{time['witness']}")
        else:
            fail("time", "outside_time")

    place = procedure.get("place")
    if place and place["strength"] in ANCHORED:
        if (evidence.get("place") or {}).get("anchor") is True:
            holders.append(f"place:{place['anchor']}")
        else:
            fail("place", "not_at_place")
    elif place and place["strength"] == "weak":
        humans = [p for p in approved if not roster.get(p, "").startswith("agent:")]
        who = {"requester": [evidence["requester"]], "each_approver": humans}.get(place["who"])
        if who is None:
            who = list(dict.fromkeys([evidence["requester"], *humans]))
        # A weak place is a set of salted cell names (spec/procedure.md §3.1): membership is all.
        cells = (evidence.get("place") or {}).get("cells") or {}
        if any(cells.get(p) not in place["weak"]["cells"] for p in who):
            fail("place", "not_at_place")

    if not satisfied(tree_of(procedure, with_conditions=False), {"vault", *approval_holders}):
        if denied:
            fail("people", "denied")
        fail("people", "approvals_missing")

    wait = procedure.get("wait") or {}
    if wait.get("min_seconds") and now - opened < wait["min_seconds"] * 1000:
        fail("wait", "waiting")
    vetoes = [v for v in evidence.get("vetoes") or [] if opened <= ms(v["at"]) <= now]
    if wait.get("veto") != "none" and vetoes:
        fail("wait", "vetoed")

    rate = procedure.get("rate")
    if rate:
        since = now - rate["per_days"] * DAY_MS
        if sum(1 for u in evidence.get("uses") or [] if since < ms(u) <= now) >= rate["max"]:
            fail("rate", "rate_limited")

    live = procedure.get("liveness")
    if live:
        seen = (evidence.get("last_seen") or {}).get(live["person"])
        if seen is None:
            fail("liveness", "no_check_in")
        elif now - ms(seen) < live["after_days"] * DAY_MS:
            fail("liveness", "checked_in")

    if procedure.get("purpose") != "optional" and not (evidence.get("purpose") or "").strip():
        fail("purpose", "purpose_missing")

    blocking = [f for f in failures if f["code"] != "approval_outside_time"]
    if not blocking:
        holders.append("vault")
    ok = not blocking and satisfied(tree_of(procedure), set(holders))
    return {"ok": ok, "failures": failures, "approved": approved}


# ---- the request lifecycle ------------------------------------------------------------------


def request_state(procedure: dict, request: dict, statements: list[dict], now: int, released: bool = False, cancelled: bool = False) -> dict:
    """A request's state from its statements and the time (seconds): {state, expires_at, failures}."""
    expires_at = request["opened_at"] + (procedure.get("wait") or {}).get("min_seconds", 0) + DEFAULT_REQUEST_TTL_S
    expires_at = min(expires_at, request.get("gate_expires_at", expires_at))
    latest: dict[str, dict] = {}
    vetoes = []
    for s in sorted(statements, key=lambda s: s["iat"]):
        if s["typ"] == "notjustme-answer/1":
            latest[s["person"]] = {"person": s["person"], "answer": s["answer"], "at": iso(s["iat"])}
        elif s["typ"] == "notjustme-withdraw/1":
            latest.pop(s["person"], None)
        elif s["typ"] == "notjustme-veto/1":
            vetoes.append({"person": s["person"], "at": iso(s["iat"])})
    radius = ((procedure.get("place") or {}).get("weak") or {}).get("radius_m")
    cells = {}
    if radius:
        for s in sorted(statements, key=lambda s: s["iat"]):
            if s["typ"] == "notjustme-place/1" and s["accuracy_m"] <= radius:
                cells[s["person"]] = s["cell"]
    evidence = {"now": iso(now), "opened_at": iso(request["opened_at"]), "requester": request["requester"], "purpose": request.get("purpose"), "approvals": list(latest.values()), "vetoes": vetoes, "place": {"cells": cells}}
    result = evaluate(procedure, evidence)

    def out(state: str) -> dict:
        return {"state": state, "expires_at": expires_at, "failures": result["failures"]}

    if released:
        return out("rehearsed" if request["kind"] == "drill" else "released")
    if cancelled:
        return out("cancelled")
    if (procedure.get("wait") or {}).get("veto") != "none" and vetoes:
        return out("vetoed")
    denied = {a["person"] for a in latest.values() if a["answer"] == "deny"}
    possible = [holder for p, holder in approval_roster(procedure).items() if p not in denied and (p != request["requester"] or procedure.get("self_approval"))]
    if denied and not satisfied(tree_of(procedure, with_conditions=False), {"vault", *possible}):
        return out("denied")
    if now >= expires_at:
        return out("expired")
    return out("ready" if result["ok"] else "open")


# ---- the audit chain ------------------------------------------------------------------------


def canonical_json(value) -> str:
    """Keys sorted by UTF-16 code units, no whitespace, safe integers only."""
    if value is None or isinstance(value, bool) or isinstance(value, str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, int):
        if abs(value) > 2**53 - 1:
            raise TypeError("canonical JSON allows only safe integers")
        return str(value)
    if isinstance(value, list):
        return "[" + ",".join(canonical_json(v) for v in value) + "]"
    if isinstance(value, dict):
        keys = sorted(value, key=lambda k: k.encode("utf-16-be"))
        return "{" + ",".join(json.dumps(k, ensure_ascii=False) + ":" + canonical_json(value[k]) for k in keys) + "}"
    raise TypeError(f"canonical JSON cannot encode {type(value).__name__}")


def entry_hash(entry: dict) -> str:
    """SHA-256 of an entry's canonical JSON, without its own hash."""
    body = {k: entry[k] for k in ("seq", "prev", "at", "kind", "body")}
    return hashlib.sha256(canonical_json(body).encode("utf-8")).hexdigest()


def verify_chain(entries: list[dict], known: dict | None = None) -> dict:
    """Checks a run of consecutive entries: {ok, head} or {ok: False, index}."""
    previous = None
    for index, entry in enumerate(entries):
        if entry_hash(entry) != entry["hash"]:
            return {"ok": False, "index": index}
        if previous is not None:
            if entry["seq"] != previous["seq"] + 1 or entry["prev"] != previous["hash"]:
                return {"ok": False, "index": index}
            if ms(entry["at"]) < ms(previous["at"]):
                return {"ok": False, "index": index}
        elif entry["seq"] == 0 and entry["prev"] != GENESIS:
            return {"ok": False, "index": index}
        previous = entry
    if known is not None:
        match = next((e for e in entries if e["seq"] == known["seq"]), None)
        first = entries[0] if entries else None
        extends = match["hash"] == known["hash"] if match else bool(first and first["seq"] == known["seq"] + 1 and first["prev"] == known["hash"])
        if not extends:
            return {"ok": False, "index": 0}
    return {"ok": True, "head": {"seq": previous["seq"], "hash": previous["hash"]} if previous else None}


if __name__ == "__main__":  # pragma: no cover
    import sys

    chain = json.load(sys.stdin)
    print(json.dumps(verify_chain(chain.get("entries", chain))))
