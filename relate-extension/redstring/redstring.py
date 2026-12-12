#!/usr/bin/env python3
"""redstring - a Relate extension (MCP stdio client).

Scaffolded by `relate extension init redstring`. The package is
`extension.json` (the manifest the host parses - mount name, MCP revision,
flag table, commit policy) plus this executable (the file the host spawns);
`README.md` is the quickstart and is not part of the install.

Glue: the transport contract lives in docs/api/extensions/spec.md, "The Transport contract". The transport and
the minimal client below are generated inline - no published client
dependency to install or manage: re-scaffold with `relate extension init`
or copy that section when the contract changes.

Edit `walk()`; everything above it is the generated glue. Standard library
only: python3 is the whole runtime.
"""

from __future__ import annotations

import json
import sys
from typing import Any

# The MCP revision this package speaks - the manifest's `protocol` and the
# handshake's `protocolVersion`. A host that answers another revision fails
# the handshake instead of downgrading.
PROTOCOL_VERSION = "2025-06-18"
NAME = "redstring"
VERSION = "0.1.0"


def read_envelope() -> dict[str, Any]:
    """The host's request envelope: the manifest's resolved flag values, one
    JSON line on stdin, written before the session starts."""
    line = sys.stdin.readline()
    if not line:
        raise SystemExit("mcp: the host wrote no request envelope")
    return json.loads(line)


class Client:
    """The minimal MCP client: one JSON-RPC line per message, ids echoed.

    The host is the MCP server - it alone owns the store - so every call
    below is a `tools/call` on its five-tool table. The handshake publishes
    the mount's caps and the store's capacity; both stay on the client after
    `start()` so a walk can size its work against them.
    """

    def __init__(self) -> None:
        self._next_id = 0
        self.caps: dict[str, Any] = {}
        self.capacity: dict[str, Any] = {}

    def _send(self, message: dict[str, Any]) -> None:
        sys.stdout.write(json.dumps(message, separators=(",", ":")) + "\n")
        sys.stdout.flush()

    def request(self, method: str, params: dict[str, Any]) -> dict[str, Any]:
        self._next_id += 1
        request_id = self._next_id
        self._send({"jsonrpc": "2.0", "id": request_id, "method": method, "params": params})
        while True:
            line = sys.stdin.readline()
            if not line:
                raise SystemExit(f"mcp: the host closed the session before answering {method}")
            message = json.loads(line)
            if message.get("id") != request_id:
                continue  # a notification, or an answer nobody asked for
            if "error" in message:
                raise SystemExit(f"mcp: {method} refused: {json.dumps(message['error'])}")
            return message.get("result", {})

    def start(self) -> dict[str, Any]:
        """Read the envelope, run the initialize handshake, confirm it."""
        envelope = read_envelope()
        result = self.request(
            "initialize",
            {
                "protocolVersion": PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {"name": NAME, "version": VERSION},
            },
        )
        answered = result.get("protocolVersion")
        if answered != PROTOCOL_VERSION:
            raise SystemExit(f"mcp: the host speaks {answered!r}, not {PROTOCOL_VERSION!r}")
        self.caps = result.get("caps", {})
        self.capacity = result.get("capacity", {})
        self._send({"jsonrpc": "2.0", "method": "notifications/initialized"})
        return envelope

    def call(self, tool: str, arguments: dict[str, Any]) -> dict[str, Any]:
        """One `tools/call`; returns the tool's JSON result."""
        result = self.request("tools/call", {"name": tool, "arguments": arguments})
        for block in result.get("content", []):
            if block.get("type") == "text":
                return json.loads(block["text"])
        raise SystemExit(f"mcp: '{tool}' answered no text content")


# ---------------------------------------------------------------------------
# RedString actions. Everything above this line is the generated glue.
#
#   relate run redstring walk    --seed MULE-V01 [--max-hops 5] [--max-degree 200] [--json] [--out FILE] -d case.rl
#   relate run redstring stamp   --target MULE-HUB1 --status CONFIRMED_MULE --note "..." \
#                                [--actor analyst|agent:claude] [--cite ID ...] [--same-as ID] [--id ID] -d case.rl
#   relate run redstring extract --seed 8000F48B0 [--hops 3] [--parquet P] [--repo DIR] -d case.rl
#
# `walk` is a port of runGraphWalk in web/src/relateEngine.ts: same Cypher, same rules,
# same scores, same stop reasons. Keep the two in step.
# ---------------------------------------------------------------------------

import math
import os
import re
import subprocess
import tempfile
import time
from datetime import datetime, timezone

WALK_SENT_CYPHER = """MATCH (a {id: $cur})-[t:SENT]->(b)
RETURN b.id AS id, t.amount AS amount, t.currency AS cur, t.ts AS ts, t.ts_str AS ts_str, t.payment_format AS fmt, t.status AS status
ORDER BY ts LIMIT 300"""

# A transfer moved money unless its status says otherwise; data without a status column counts as moved.
MOVED_STATUSES = ["success", "succeeded", "completed"]
# How long after a transfer the receiver must send money on for "money moves on".
ONWARD_WINDOW_SEC = 86400

WALK_ONWARD_CYPHER = """UNWIND $pairs AS p
MATCH (b {id: p.id})
RETURN p.id AS id, p.ts AS ts, COUNT {
  MATCH (b)-[o:SENT]->(x) WHERE x <> b
    AND (o.status IS NULL OR toLower(o.status) IN $moved)
    AND (p.ts IS NULL OR (o.ts >= p.ts AND o.ts - p.ts <= $window))
} > 0 AS onward"""

WALK_BRIDGE_CYPHER = """MATCH (a {id: $cur})-[:USED_DEVICE|LOGGED_IN_FROM]->(x)<-[:USED_DEVICE|LOGGED_IN_FROM]-(b)
WHERE b.id <> a.id
RETURN b.id AS id, labels(x)[0] AS kind, x.id AS via
UNION
MATCH (a {id: $cur})-[:SAME_AS]-(b)
RETURN b.id AS id, 'SAME_AS' AS kind, null AS via"""

WALK_STATS_CYPHER = """UNWIND $ids AS bid
MATCH (b {id: bid})
OPTIONAL MATCH (b)-[o:SENT]->()
WITH b, count(o) AS out_deg
OPTIONAL MATCH (b)<-[i:SENT]-()
WITH b, out_deg, count(i) AS in_deg
OPTIONAL MATCH (j:Judgment {status: 'WHITELISTED_BENIGN'})-[:DECIDED]->(b)
RETURN b.id AS id, coalesce(b.holder_name, b.name, b.id) AS label, out_deg, in_deg, count(j) > 0 AS benign"""

WALK_OWNERSHIP_CYPHER = """MATCH (a {id: $cur})-[r]-(b) WHERE NOT b:Judgment
OPTIONAL MATCH (b)--(n) WHERE NOT n:Judgment
WITH a, r, b, count(DISTINCT n) AS deg
OPTIONAL MATCH (j:Judgment {status: 'WHITELISTED_BENIGN'})-[:DECIDED]->(b)
RETURN b.id AS id, coalesce(b.name, b.holder_name, b.id) AS label, type(r) AS rel,
       coalesce(a.jurisdiction, '') AS ja, coalesce(b.jurisdiction, '') AS jb, deg, count(j) > 0 AS benign
LIMIT 300"""

CASHOUT_FORMATS = {"CASH_OUT", "Crypto-Ramp"}
NO_OUTFLOW = "has 0 outgoing :SENT edges in this slice"
STOP_TEXT = {
    "CYCLE_CLOSED": "the money returned to an account already on the walk",
    "REACHED_CASHOUT_SINK": "the money reached a cash-out sink",
    "END_OF_DATA": "the account has no outgoing payments in this data slice (not proof of a cash-out)",
    "STOPPED_AT_SUPERNODE_OR_BENIGN": "every onward branch is a supernode, whitelisted benign, or already walked",
    "NO_FORWARD_EDGES": "no scoring onward link exists",
    "MAX_HOPS_REACHED": "the hop budget is used up",
}


def js_round(v):
    return math.floor(v + 0.5)  # Math.round, not banker's rounding


def num(v):
    try:
        return float(v or 0) or 0
    except (TypeError, ValueError):
        return 0


def moved_money(status):
    return status is None or str(status).lower() in MOVED_STATUSES


def onward_key(id_, ts):
    return (str(id_), None if ts is None else num(ts))


def fmt_amt(v):
    return f"${js_round(v):,}"


def fmt_dwell(sec):
    return f"{js_round(sec / 60)}m" if sec < 3600 else f"{sec / 3600:.1f}h"


def score_key(c):
    """byScore: highest score first; ties go to the earliest transfer, then the id."""
    # ponytail: plain string order stands in for JS localeCompare; ids here are ASCII.
    return (-c["score"], c["ts"] if c.get("ts") is not None else math.inf, c["toId"])


class Walker:
    def __init__(self, client):
        self.client = client
        self.runs = []

    def q(self, label, cypher, params=None):
        t0 = time.perf_counter()
        res = self.client.call("read_cypher", {"statement": cypher, "parameters": params or {}})
        self.runs.append({"label": label, "cypher": cypher, "ms": round((time.perf_counter() - t0) * 1000, 2)})
        return res.get("rows", [])

    def transaction_hop(self, current, visited, max_degree, t_in, amt_in, can_close_cycle):
        sent = self.q("Walk: Outgoing :SENT", WALK_SENT_CYPHER, {"cur": current})
        pairs = list(dict.fromkeys(onward_key(e["id"], e.get("ts")) for e in sent if moved_money(e.get("status"))))
        onward = set()
        if pairs:
            rows = self.q("Walk: Money Moves On", WALK_ONWARD_CYPHER,
                          {"pairs": [{"id": i, "ts": t} for i, t in pairs], "moved": MOVED_STATUSES, "window": ONWARD_WINDOW_SEC})
            onward = {onward_key(r["id"], r.get("ts")) for r in rows if r.get("onward") is True}
        bridges = [b for b in self.q("Walk: Red-String Bridges", WALK_BRIDGE_CYPHER, {"cur": current})
                   if str(b["id"]) != current]
        ids = list(dict.fromkeys(str(r["id"]) for r in sent + bridges))
        if not ids:
            return []
        stats = {str(r["id"]): r for r in self.q("Walk: Target Degree + Whitelist", WALK_STATS_CYPHER, {"ids": ids})}

        best = {}
        for e in sent:
            id_ = str(e["id"])
            # Elliptic stores a 1.0 placeholder tagged BTC-FLOW. Never cite it as money.
            amount = None if e.get("amount") is None or e.get("cur") == "BTC-FLOW" else num(e["amount"])
            ts = None if e.get("ts") is None else num(e["ts"])
            c = {"toId": id_, "toLabel": id_, "edgeType": "SENT", "score": 0, "reasons": [], "amount": amount, "ts": ts}
            if e.get("ts_str") is not None:
                c["tsStr"] = str(e["ts_str"])
            timed = ts is not None
            forward = not timed or t_in is None or ts >= t_in
            if forward:
                c["score"] += 40
                c["reasons"].append("+40 forward-in-time" if timed else "+40 onward flow (no timestamps)")
            if t_in is not None and ts is not None and ts >= t_in:
                c["dwellSec"] = ts - t_in
                ratio = amount / amt_in if amt_in and amount is not None else None
                if ratio is not None:
                    c["retentionPct"] = js_round(ratio * 100)
                if c["dwellSec"] <= 3600 and ratio is not None and 0.5 <= ratio <= 1.05:
                    c["score"] += 30
                    c["reasons"].append(f"+30 fast dwell {fmt_dwell(c['dwellSec'])} (<60m), {c['retentionPct']}% retained")
            if id_ in visited:
                if forward and can_close_cycle:
                    c["score"] += 45
                    c["reasons"].append(f"+45 cycle closed back to {id_}")
                else:
                    c["skippedReason"] = "Already on this walk"
            if not forward and not c.get("skippedReason"):
                c["skippedReason"] = "Backward in time"
            fmt = str(e.get("fmt") or "")
            c["sink"] = f"received a {fmt} transfer" if fmt in CASHOUT_FORMATS else None
            # Money that keeps moving is the trail; a cash-out ends it on purpose and scores the same.
            if c["sink"]:
                c["score"] += 25
                c["reasons"].append(f"+25 cash-out ({fmt})")
            elif onward_key(id_, ts) in onward:
                c["score"] += 25
                c["reasons"].append("+25 money moves on within 24h" if timed else "+25 money moves on")
            if not moved_money(e.get("status")):
                c["skippedReason"] = f"{e.get('status')} transfer: no money moved"
            prev = best.get(id_)
            if not prev or score_key(c) < score_key(prev) or (prev.get("skippedReason") and not c.get("skippedReason")):
                best[id_] = c

        for b in bridges:
            id_ = str(b["id"])
            kind = str(b["kind"])
            via = None if b.get("via") is None else str(b["via"])
            reason = f"+35 red-string bridge ({'[:SAME_AS]' if kind == 'SAME_AS' else f'shared :{kind} {via}'})"
            c = best.get(id_)
            if c and any(r.startswith("+35") for r in c["reasons"]):
                continue
            if id_ in visited:
                if not c:
                    best[id_] = {"toId": id_, "toLabel": id_, "edgeType": "SAME_AS" if kind == "SAME_AS" else kind,
                                 "score": 35, "reasons": [reason], "via": via, "skippedReason": "Already on this walk"}
                continue
            if c:
                c["score"] += 35
                c["reasons"].append(reason)
                if c.get("skippedReason") == "Backward in time":
                    del c["skippedReason"]
            else:
                best[id_] = {"toId": id_, "toLabel": id_,
                             "edgeType": "SAME_AS" if kind == "SAME_AS" else f"SHARED_{kind.upper()}",
                             "score": 35, "reasons": [reason], "via": via}

        for c in best.values():
            s = stats.get(c["toId"], {})
            c["toLabel"] = str(s.get("label", c["toId"]))
            out_deg = num(s.get("out_deg"))
            degree = int(out_deg + num(s.get("in_deg")))
            if degree > max_degree or s.get("benign") is True:
                why = "WHITELISTED_BENIGN" if s.get("benign") is True else f"degree {degree} > {max_degree}"
                c["skippedReason"] = f"Supernode / benign whitelist ({why})"
            # Only money can reach a cash-out sink; a device / [:SAME_AS] jump to a quiet account is not one.
            if out_deg == 0 and not c.get("sink") and c["edgeType"] == "SENT":
                c["sink"] = NO_OUTFLOW
        return list(best.values())

    def ownership_hop(self, current, visited, max_degree):
        best = {}
        for r in self.q("Walk: Ownership Links", WALK_OWNERSHIP_CYPHER, {"cur": current}):
            id_, rel, deg = str(r["id"]), str(r["rel"]), int(num(r.get("deg")))
            # ICIJ writes "Unknown" when the registry is blank; that is no jurisdiction, not a different one.
            ja, jb = ("" if re.fullmatch(r"(?i)unknown", str(j).strip()) else str(j).strip() for j in (r["ja"], r["jb"]))
            c = {"toId": id_, "toLabel": str(r["label"]), "edgeType": rel, "score": 0, "reasons": []}
            if rel == "SAME_AS":
                c["score"] += 45
                c["reasons"].append("+45 [:SAME_AS] identity bridge")
            if ja and jb and ja != jb:
                c["score"] += 35
                c["reasons"].append(f"+35 cross-jurisdiction ({ja} → {jb})")
            if 2 <= deg <= 50:
                c["score"] += 25
                c["reasons"].append(f"+25 connector (degree {deg})")
            if id_ in visited:
                c["skippedReason"] = "Already on this walk"
            elif deg > max_degree or r.get("benign") is True:
                why = "WHITELISTED_BENIGN" if r.get("benign") is True else f"degree {deg} > {max_degree}"
                c["skippedReason"] = f"Supernode / benign whitelist ({why})"
            prev = best.get(id_)
            if not prev or c["score"] > prev["score"]:
                best[id_] = c
        return list(best.values())

    def walk(self, seed, max_hops=5, max_degree=200):
        t0 = time.perf_counter()
        probe = self.q("Graph-Walking Cursor: Mode", "MATCH ()-[t:SENT]->() WITH t LIMIT 1 RETURN count(t) AS n")
        mode = "transaction" if probe and num(probe[0].get("n")) > 0 else "ownership"
        seed_rows = self.q("Graph-Walking Cursor: Seed",
                           "MATCH (a {id: $id}) RETURN coalesce(a.holder_name, a.name, a.id) AS label LIMIT 1", {"id": seed})
        if not seed_rows:
            raise SystemExit(f"redstring walk: no node with id '{seed}' in this store")
        seed_label = str(seed_rows[0].get("label", seed))
        labels, visited, steps = {seed: seed_label}, [seed], []
        current, t_in, amt_in = seed, None, None

        for hop in range(1, max_hops + 1):
            self.runs = []
            if mode == "transaction":
                close = hop >= 2 and all((s["chosen"] or {}).get("edgeType") == "SENT" for s in steps)
                cands = self.transaction_hop(current, visited, max_degree, t_in, amt_in, close)
            else:
                cands = self.ownership_hop(current, visited, max_degree)
            for c in cands:
                labels[c["toId"]] = c["toLabel"]
            live = sorted((c for c in cands if not c.get("skippedReason") and c["score"] > 0), key=score_key)
            chosen = live[0] if live else None
            alternatives = (live[1:4] + [c for c in cands if c.get("skippedReason")
                                         and c["skippedReason"] != "Already on this walk"])[:6]
            stop = None
            if not chosen:
                stop = ("STOPPED_AT_SUPERNODE_OR_BENIGN"
                        if any((c.get("skippedReason") or "").startswith("Supernode") for c in cands) else "NO_FORWARD_EDGES")
            elif any("cycle closed" in r for r in chosen["reasons"]):
                stop = "CYCLE_CLOSED"
            elif chosen.get("sink"):
                stop = "END_OF_DATA" if chosen["sink"] == NO_OUTFLOW else "REACHED_CASHOUT_SINK"
                chosen["reasons"].append(f"stop: {chosen['toId']} {chosen['sink']}")
            elif hop == max_hops:
                stop = "MAX_HOPS_REACHED"
            steps.append({
                "hop": hop, "fromId": current, "fromLabel": labels.get(current, current),
                "chosen": strip(chosen) if chosen else None, "alternatives": [strip(a) for a in alternatives],
                "stopReason": stop,
                "cypher": "\n\n".join(f"// {r['label']}\n{r['cypher']}" for r in self.runs),
                "elapsedMs": round(sum(r["ms"] for r in self.runs), 2),
            })
            if not chosen or stop:
                break
            if chosen["toId"] not in visited:
                visited.append(chosen["toId"])
            current = chosen["toId"]
            if chosen.get("ts") is not None:
                t_in = chosen["ts"]
            # A bridge hop moves no money, so the next hop has no inflow to measure dwell / retention against.
            amt_in = chosen.get("amount") if chosen["edgeType"] == "SENT" else None

        w = {"seedId": seed, "seedLabel": seed_label, "mode": mode, "steps": steps, "visitedIds": visited,
             "summary": "", "totalElapsedMs": round((time.perf_counter() - t0) * 1000, 1)}
        w["summary"] = summarize(w)
        w["path"] = [seed] + [s["chosen"]["toId"] for s in steps if s["chosen"]]
        return w


def strip(c):
    """Drop the internal sink flag and empty optionals, like stripSink + undefined in the TS engine."""
    return {k: v for k, v in c.items() if k != "sink" and v is not None}


def summarize(w):
    walked = [s for s in w["steps"] if s["chosen"]]
    last = w["steps"][-1] if w["steps"] else None
    stop = (last or {}).get("stopReason") or "NO_FORWARD_EDGES"
    inspected = sum(len(s["alternatives"]) for s in w["steps"])
    skipped = sum(1 for s in w["steps"] for a in s["alternatives"] if (a.get("skippedReason") or "").startswith("Supernode"))
    if not walked:
        tail = f" {skipped} branch{' was' if skipped == 1 else 'es were'} skipped as supernode or benign." if skipped else ""
        return (f"Walk from {w['seedId']} ({w['mode']} rules) found no onward hop: stopped with {stop} "
                f"because {STOP_TEXT.get(stop, stop)}.{tail}")
    legs = []
    for s in walked:
        c, facts = s["chosen"], []
        sent = c["edgeType"] == "SENT"
        if c.get("amount") is not None and sent:
            facts.append(fmt_amt(c["amount"]))
        if c.get("dwellSec") is not None and sent:
            facts.append(f"{fmt_dwell(c['dwellSec'])} dwell")
        if c.get("retentionPct") is not None and c["retentionPct"] <= 105 and sent:
            facts.append(f"{c['retentionPct']}% retained")
        if c.get("via"):
            facts.append(f"via {c['via']}")
        if not sent and not c.get("via"):
            facts.append(f"[:{c['edgeType']}]")
        legs.append(f"{c['toId']} ({', '.join(facts)})" if facts else c["toId"])
    end = walked[-1]["chosen"]["toId"]
    if stop in ("REACHED_CASHOUT_SINK", "END_OF_DATA"):
        why = next((r[6:] for r in walked[-1]["chosen"]["reasons"] if r.startswith("stop: ")), f"{end} is a sink")
    elif stop == "CYCLE_CLOSED":
        why = f"the flow returned to {end}"
    else:
        why = STOP_TEXT.get(stop, stop)
    n = len(walked)
    chain = " → ".join([w["seedId"]] + legs)
    return (f"Walk from {w['seedId']} took {n} hop{'' if n == 1 else 's'} on {w['mode']} rules: "
            f"{chain}. Stopped with {stop} because {why}. "
            f"{inspected} other branch{' was' if inspected == 1 else 'es were'} inspected"
            f"{f', {skipped} skipped as supernode or benign' if skipped else ''}.")


def ledger(w):
    """Plain-text audit ledger: one block per hop, every claim tied to a queried edge."""
    out = [f"RedString walk from {w['seedId']} ({w['seedLabel']}), {w['mode']} rules",
           f"path: {' -> '.join(w['path'])}", f"stop: {w['steps'][-1]['stopReason'] if w['steps'] else 'NO_FORWARD_EDGES'}", ""]
    for s in w["steps"]:
        c = s["chosen"]
        if c:
            amt = f" {fmt_amt(c['amount'])}" if c.get("amount") is not None and c["edgeType"] == "SENT" else ""
            when = f" at {c['tsStr']}" if c.get("tsStr") else ""
            out.append(f"hop {s['hop']}: {s['fromId']} -[{c['edgeType']}{amt}{when}]-> {c['toId']} ({c['toLabel']}) score {c['score']}")
            out += [f"    {r}" for r in c["reasons"]]
        else:
            out.append(f"hop {s['hop']}: {s['fromId']} has no scoring onward link")
        for a in s["alternatives"]:
            out.append(f"    alt {a['toId']} score {a['score']}" + (f" skipped: {a['skippedReason']}" if a.get("skippedReason") else ""))
        if s["stopReason"]:
            out.append(f"    STOP {s['stopReason']}: {STOP_TEXT.get(s['stopReason'], '')}")
    out += ["", w["summary"]]
    return "\n".join(out)


def action_walk(client, env):
    seed = env.get("seed") or ""
    if not seed:
        raise SystemExit("redstring walk: --seed ID is required")
    w = Walker(client).walk(seed, int(env.get("max-hops") or 5), int(env.get("max-degree") or 200))
    body = json.dumps(w, ensure_ascii=False) if env.get("json") else ledger(w)
    # report_output is one line, so the multi-line ledger goes to --out; --json fits on the line itself.
    text = body if env.get("json") else w["summary"]
    if env.get("out"):
        path = os.path.abspath(env["out"])
        with open(path, "w", encoding="utf-8") as f:
            f.write(body + "\n")
        text = w["summary"] + f" Ledger: {path}"
    client.call("report_output", {"text": text, "starters": [] if env.get("json") else [
        f"MATCH (n) WHERE n.id IN {json.dumps(w['path'])} RETURN n"]})


STAMP = """MATCH (t {id: $target}) WHERE NOT t:Judgment AND NOT t:CaseMeta
OPTIONAL MATCH (old:Judgment {id: $id})
DETACH DELETE old
WITH DISTINCT t
CREATE (j:Judgment {id: $id, actor: $actor, status: $status, note: $note, cites: $cites, created_at: $created_at})-[:DECIDED]->(t)
RETURN j.id AS id"""

SAME_AS = """MATCH (a {id: $target}), (b {id: $other}) WHERE NOT a:Judgment AND NOT b:Judgment
OPTIONAL MATCH (a)-[old:SAME_AS]-(b)
DELETE old
WITH DISTINCT a, b
CREATE (a)-[:SAME_AS {actor: $actor, judgment_id: $id}]->(b)
RETURN a.id AS a, b.id AS b"""


def action_stamp(client, env):
    target, status = env.get("target") or "", env.get("status") or ""
    if not target or not status:
        raise SystemExit("redstring stamp: --target ID and --status STATUS are required")
    actor = env.get("actor") or "analyst"
    other = env.get("same-as") or ""
    cites = list(env.get("cite") or [])
    for c in [target] + ([other] if other else []):
        if c not in cites:
            cites.append(c)
    # Re-stamping the same actor/status/target replaces the old judgment, like the browser does.
    jid = env.get("id") or re.sub(r"[^A-Za-z0-9_-]+", "-", f"J-{actor}-{status}-{target}" + (f"-{other}" if other else ""))
    found = client.call("read_cypher", {"statement": "UNWIND $ids AS i OPTIONAL MATCH (n {id: i}) RETURN i AS id, count(n) AS n",
                                        "parameters": {"ids": cites}})
    missing = [r["id"] for r in found.get("rows", []) if not r["n"]]
    if missing:
        raise SystemExit(f"redstring stamp: cited ids not in this store: {', '.join(missing)}")
    params = {"id": jid, "actor": actor, "status": status, "note": env.get("note") or "", "cites": cites,
              "target": target, "other": other, "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
    client.call("write_cypher", {"statement": STAMP, "parameters": params})
    msg = f"redstring: stamped (:Judgment {{id: '{jid}', actor: '{actor}', status: '{status}'}})-[:DECIDED]->({target}), cites {cites}"
    if other:
        client.call("write_cypher", {"statement": SAME_AS, "parameters": params})
        msg += f"; ({target})-[:SAME_AS]->({other})"
    client.call("report_output", {"text": msg, "starters": [
        "MATCH (j:Judgment)-[:DECIDED]->(t) RETURN j.id, j.actor, j.status, j.cites, t.id ORDER BY j.created_at"]})


def action_extract(client, env):
    """Run scripts/extract_case.py, then load its case bundle into this store with case_to_rl's Cypher."""
    repo = os.path.abspath(env.get("repo") or os.getcwd())
    script = os.path.join(repo, "scripts", "extract_case.py")
    if not os.path.exists(script):
        raise SystemExit(f"redstring extract: {script} not found; run from the redstring checkout or pass --repo")
    seed = env.get("seed") or ""
    with tempfile.TemporaryDirectory() as tmp:
        out_json = os.path.join(tmp, "case.json")
        cmd = [sys.executable, script, "--parquet", env.get("parquet") or "data/raw/ibm_hi_small_0.parquet",
               "--hops", str(env.get("hops") or 3), "--max-degree", str(env.get("max-degree") or 200),
               "--max-edges", str(env.get("max-edges") or 2500),
               "--out-rl", os.path.join(tmp, "throwaway.rl"), "--out-json", out_json]
        cmd += ["--seed", seed] if seed else ["--auto-seed"]
        proc = subprocess.run(cmd, cwd=repo, capture_output=True, text=True)
        if proc.returncode != 0:
            raise SystemExit(f"redstring extract: extract_case.py failed:\n{proc.stderr or proc.stdout}")
        bundle = json.load(open(out_json, encoding="utf-8"))
    sys.path.insert(0, os.path.join(repo, "scripts"))
    from case_to_rl import statements  # noqa: E402  (the same Cypher case_to_rl.py materializes)
    for st in statements(bundle):
        client.call("write_cypher", {"statement": st})
    m = bundle["meta"]
    client.call("report_output", {"text": f"redstring: extracted {m['case_id']}: {m['account_count']} accounts, "
                                          f"{m['tx_count']} txs, {m['supernodes_skipped']} supernodes not expanded",
                                  "starters": ["MATCH (a:Account)-[t:SENT]->(b:Account) RETURN a.id, t.amount, t.ts_str, b.id LIMIT 25"]})


# Convicted Exposure: the same Cypher as EXPOSURE_* in web/src/relateEngine.ts (exposure.check.ts fails on drift).
EXPOSURE_MATCH = """MATCH (u:Account)
WHERE id(u) % $buckets = $bucket AND coalesce(u.is_laundering_gt, false) = false AND ($kind = '' OR u.kind = $kind)
  AND NOT EXISTS { (:Judgment {status: 'CONFIRMED_MULE'})-[:DECIDED]->(u) }
  AND COUNT { (u)-[:SENT]-() } >= CASE WHEN $minConvicted > $minTransfers THEN $minConvicted ELSE $minTransfers END
CALL (u) {
  MATCH (u)-[t:SENT]-(c:Account)
  WHERE c <> u AND (c.is_laundering_gt = true OR EXISTS { (:Judgment {status: 'CONFIRMED_MULE'})-[:DECIDED]->(c) })
    AND ($direction = 'both' OR ($direction = 'in' AND endNode(t) = u) OR ($direction = 'out' AND startNode(t) = u))
    AND ($includeFailed OR t.status IS NULL OR toLower(t.status) IN ['success', 'succeeded', 'completed'])
  RETURN count(DISTINCT c.id) AS convicted, count(t) AS transfers, sum(t.amount) AS amount, collect(DISTINCT c.id) AS convicted_ids
}
WITH u, convicted, transfers, amount, convicted_ids
WHERE convicted >= $minConvicted AND transfers >= $minTransfers
WITH u, convicted, transfers, amount, convicted_ids, size(COLLECT { MATCH (u)-[:SENT]-(x) RETURN DISTINCT x.id }) AS counterparties
WHERE counterparties <= $maxCounterparties"""

EXPOSURE_FIND = EXPOSURE_MATCH + """
RETURN u.id AS id, labels(u)[0] AS type, coalesce(u.holder_name, u.id) AS label,
       convicted, transfers, amount, counterparties, convicted_ids[0..50] AS convicted_ids
ORDER BY convicted DESC, transfers DESC, id
LIMIT $limit"""

EXPOSURE_CLEAR = """MATCH (j:Judgment {actor: 'rule:convicted-exposure'})
DETACH DELETE j
RETURN count(*) AS cleared"""

EXPOSURE_STAMP = EXPOSURE_MATCH + """
CREATE (j:Judgment {id: 'EXPOSURE-' + u.id, actor: 'rule:convicted-exposure', status: 'SUSPECTED',
  note: 'Dealt with ' + toString(convicted) + ' convicted accounts in ' + toString(transfers) + ' transfers. Rule: ' + $rule,
  cites: [u.id] + convicted_ids, convicted: convicted, transfers: transfers, created_at: $now})-[:DECIDED]->(u)
RETURN count(j) AS stamped"""

RELATE_LIMIT = re.compile(r"NestedEvaluationBudgetExceeded|safety limit", re.I)
MAX_EXPOSURE_BUCKETS = 256


def exposure_rule(p):
    """The thresholds in words, as exposureRule() writes them in the browser."""
    return (f">= {p['minConvicted']} convicted, >= {p['minTransfers']} transfers, direction {p['direction']}, "
            f"kind {p['kind'] or 'any'}, <= {p['maxCounterparties']} counterparties, "
            f"{'all statuses' if p['includeFailed'] else 'success only'}")


def run_exposure(client, tool, statement, params, before=None):
    """One statement per id(u) % buckets, like runExposure() in the browser: when Relate refuses a bucket for its
    value or nested-evaluation limit, `before` runs again and every bucket runs again with 4 times as many buckets."""
    buckets = 1
    while True:
        if before:
            before()
        rows = []
        try:
            for bucket in range(buckets):
                rows += client.call(tool, {"statement": statement, "parameters": {**params, "buckets": buckets, "bucket": bucket}}).get("rows", [])
            return rows, buckets
        except SystemExit as err:
            if not RELATE_LIMIT.search(str(err)) or buckets >= MAX_EXPOSURE_BUCKETS:
                raise
            buckets *= 4


def action_exposure(client, env):
    """Accounts that dealt with convicted accounts; --stamp writes every match as a SUSPECTED judgment."""
    direction = env.get("direction") or "both"
    if direction not in ("both", "in", "out"):
        raise SystemExit("redstring exposure: --direction is both, in or out")
    p = {"minConvicted": int(env.get("min-convicted") or 2), "minTransfers": int(env.get("min-transfers") or 3),
         "direction": direction, "kind": env.get("kind") or "", "maxCounterparties": int(env.get("max-counterparties") or 200),
         "includeFailed": bool(env.get("include-failed"))}
    limit = int(env.get("limit") or 25)
    rows, buckets = run_exposure(client, "read_cypher", EXPOSURE_FIND, {**p, "limit": limit})
    rows = sorted(rows, key=lambda r: (-r["convicted"], -r["transfers"], r["id"]))[:limit]
    split = f", {buckets} statements" if buckets > 1 else ""
    lines = [f"redstring exposure ({exposure_rule(p)}{split}): top {len(rows)}"]
    for r in rows:
        lines.append(f"{r['id']}  convicted {r['convicted']}  transfers {r['transfers']}  amount {round(r['amount'] or 0)}  "
                     f"counterparties {r['counterparties']}  e.g. {', '.join(r['convicted_ids'][:5])}")
    if env.get("stamp"):
        # write_cypher answers with write counters, not the RETURN rows: count the rule's judgments by reading.
        count = "MATCH (j:Judgment {actor: 'rule:convicted-exposure'}) RETURN count(j) AS n"
        cleared = client.call("read_cypher", {"statement": count})["rows"][0]["n"]
        params = {**p, "rule": exposure_rule(p), "now": datetime.now(timezone.utc).isoformat(timespec="seconds")}
        run_exposure(client, "write_cypher", EXPOSURE_STAMP, params,
                     before=lambda: client.call("write_cypher", {"statement": EXPOSURE_CLEAR}))
        stamped = client.call("read_cypher", {"statement": count})["rows"][0]["n"]
        lines.append(f"stamped {stamped} (:Judgment {{actor: 'rule:convicted-exposure', status: 'SUSPECTED'}}), cleared {cleared} older")
    body = json.dumps({"params": p, "rows": rows}, ensure_ascii=False) if env.get("json") else "\n".join(lines)
    text = body if env.get("json") else lines[0] + (f"; {lines[-1]}" if env.get("stamp") else "")
    if env.get("out"):
        path = os.path.abspath(env["out"])
        with open(path, "w", encoding="utf-8") as f:
            f.write(body + "\n")
        text += f" Report: {path}"
    client.call("report_output", {"text": text, "starters": [
        "MATCH (j:Judgment {actor: 'rule:convicted-exposure'})-[:DECIDED]->(u) RETURN u.id, j.note, j.cites ORDER BY j.convicted DESC LIMIT 25"]})

ACTIONS = {"walk": action_walk, "stamp": action_stamp, "extract": action_extract, "exposure": action_exposure}


def walk(client: Client, envelope: dict[str, Any]) -> None:
    """Dispatch on the positional action: walk, stamp, extract or exposure."""
    action = envelope.get("action") or "walk"
    if action not in ACTIONS:
        raise SystemExit(f"redstring: unknown action '{action}' (walk, stamp, extract, exposure)")
    ACTIONS[action](client, envelope)


def main() -> None:
    client = Client()
    walk(client, client.start())


if __name__ == "__main__":
    main()
