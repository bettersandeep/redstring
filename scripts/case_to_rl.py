#!/usr/bin/env python3
"""Case JSON (mule or ICIJ bundle, optional `judgments`) -> RelateDB .rl.

Mule bundle: accounts / transactions / devices / ips / infra_links (+ meta, proactive_scan).
ICIJ bundle: nodes / relationships (or edges) (+ meta).
Both may carry `judgments: [{id, actor, status, note, cites, target_id, created_at}]`,
stored as (:Judgment {...})-[:DECIDED]->(target). [:SAME_AS] merges are ordinary edges
(an infra_links triple in the mule format, a relationship in the ICIJ format).

Every property is written as-is, so scripts/rl_to_case.py gives back the same bundle.
Top-level keys that are not graph data (meta, proactive_scan, ...) live on one
(:CaseMeta) node as JSON. proactive_scan.flagged_accounts are also stamped as
(:Judgment {actor: 'daily-mule-watchdog'}) nodes, exactly as the browser does on load,
so an agent on MCP sees them too.

Usage: python3 scripts/case_to_rl.py web/public/data/mule_case.json out.rl
"""

import json
import re
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from daily_mule_scan import RELATE_BIN  # noqa: E402

GRAPH_KEYS = {"accounts", "transactions", "devices", "ips", "infra_links",
              "nodes", "relationships", "edges", "judgments"}
INFRA_LABEL = {"USED_DEVICE": "Device", "LOGGED_IN_FROM": "IPSubnet"}
CHUNK = 400


def lit(v) -> str:
    """Python value -> Cypher literal. Floats use repr, so they round-trip exactly."""
    if v is None:
        return "null"
    if isinstance(v, bool):
        return "true" if v else "false"
    if isinstance(v, (int, float)):
        return repr(v)
    if isinstance(v, str):
        return "'" + v.replace("\\", "\\\\").replace("'", "\\'").replace("\n", "\\n").replace("\r", "\\r") + "'"
    if isinstance(v, (list, tuple)):
        return "[" + ", ".join(lit(x) for x in v) + "]"
    if isinstance(v, dict):
        return "{" + ", ".join(f"`{k}`: {lit(x)}" for k, x in v.items()) + "}"
    raise TypeError(f"cannot write {type(v).__name__} to Cypher")


def ident(v: str) -> str:
    return re.sub(r"[^A-Za-z0-9_]", "_", str(v or "")) or "CONNECTED_TO"


def bundle_kind(bundle: dict) -> str:
    if "accounts" in bundle:
        return "mule"
    if "nodes" in bundle:
        return "icij"
    raise ValueError("expected a mule bundle (accounts/transactions) or an ICIJ bundle (nodes/relationships)")


def _chunks(rows, n=CHUNK):
    for i in range(0, len(rows), n):
        yield rows[i:i + n]


def create_nodes(label: str, rows: list) -> list:
    return [f"UNWIND {lit(c)} AS r CREATE (n:{ident(label)}) SET n = r" for c in _chunks(rows)]


def create_edges(rtype: str, rows: list, src_label: str = "", dst_label: str = "") -> list:
    """rows: {f: from id, t: to id, p: property map}."""
    a = f"a:{src_label} " if src_label else "a "
    b = f"b:{dst_label} " if dst_label else "b "
    return [f"UNWIND {lit(c)} AS r MATCH ({a}{{id: r.f}}), ({b}{{id: r.t}}) "
            f"CREATE (a)-[e:{ident(rtype)}]->(b) SET e = r.p" for c in _chunks(rows)]


def judgment_statement(j: dict, extra=None, labels: str = "") -> str:
    """labels: ':A|B' so the target lookup uses the id indexes; empty scans every node."""
    props = {k: v for k, v in j.items() if k != "target_id" and v is not None}
    props.update(extra or {})
    return (f"MATCH (t{labels} {{id: {lit(j['target_id'])}}}) WHERE NOT t:Judgment AND NOT t:CaseMeta "
            f"CREATE (j:Judgment) SET j = {lit(props)} CREATE (j)-[:DECIDED]->(t)")


def statements(bundle: dict) -> list:
    """Cypher statements (no parameters) that build the case graph."""
    kind = bundle_kind(bundle)
    # Id indexes first, on the empty store: each judgment then finds its target by index, not by a scan.
    node_labels = (["Account", "Device", "IPSubnet"] if kind == "mule"
                   else sorted({ident(n.get("label") or "Node") for n in bundle.get("nodes", [])}))
    labels = ":" + "|".join(node_labels) if node_labels else ""
    out = [f"CREATE INDEX {l.lower()}_id IF NOT EXISTS FOR (n:{l}) ON (n.id)" for l in node_labels + ["Judgment"]]
    if kind == "mule":
        accounts = []
        for a in bundle.get("accounts", []):
            a = dict(a)
            if "is_laundering_ground_truth" in a:
                a["is_laundering_gt"] = a.pop("is_laundering_ground_truth")
            accounts.append(a)
        out += create_nodes("Account", accounts)
        out += create_nodes("Device", bundle.get("devices", []))
        out += create_nodes("IPSubnet", [{"id": ip["cidr"], **ip} for ip in bundle.get("ips", [])])
        for c in _chunks(bundle.get("transactions", []), 300):
            rows = [{"f": t["from_id"], "t": t["to_id"],
                     "p": {k: v for k, v in t.items() if k not in ("from_id", "to_id")}} for t in c]
            out += create_edges("SENT", rows, "Account", "Account")
        by_rel = {}
        for src, rel, dst in bundle.get("infra_links", []):
            by_rel.setdefault(rel, []).append({"f": src, "t": dst, "p": {"synthetic": True} if rel in INFRA_LABEL else {}})
        for rel, rows in by_rel.items():
            out += create_edges(rel, rows, "Account", INFRA_LABEL.get(rel, ""))
    else:
        by_label = {}
        for n in bundle["nodes"]:
            by_label.setdefault(n.get("label") or "Node", []).append({k: v for k, v in n.items() if k != "label"})
        for label, rows in by_label.items():
            out += create_nodes(label, rows)
        by_type = {}
        for r in bundle.get("relationships", bundle.get("edges", [])):
            by_type.setdefault(r.get("type") or "CONNECTED_TO", []).append(
                {"f": r["from_id"], "t": r["to_id"], "p": {k: v for k, v in r.items() if k not in ("from_id", "to_id", "type")}})
        for rtype, rows in by_type.items():
            out += create_edges(rtype, rows)

    rest = {k: v for k, v in bundle.items() if k not in GRAPH_KEYS}
    if "edges" in bundle and "relationships" not in bundle:
        rest["_edges_key"] = "edges"
    out.append(f"CREATE (:CaseMeta {{id: 'CASE-META', format: {lit(kind)}, json: {lit(json.dumps(rest))}}})")
    for aid in (bundle.get("proactive_scan") or {}).get("flagged_accounts", []):
        out.append(judgment_statement(
            {"id": f"JDG-{aid}", "actor": "daily-mule-watchdog", "status": "FLAGGED_FOR_TRIAGE", "target_id": aid},
            {"derived_from": "proactive_scan"}, labels))
    for j in bundle.get("judgments", []):
        out.append(judgment_statement(j, labels=labels))
    return out


def materialize(bundle: dict, out_rl: Path) -> None:
    out_rl = Path(out_rl)
    if out_rl.exists():
        out_rl.unlink()
    out_rl.parent.mkdir(parents=True, exist_ok=True)
    script = ";\n".join(statements(bundle)) + ";\n"
    subprocess.run([RELATE_BIN, "query", "-d", str(out_rl), "--durability-mode", "everysecond"],
                   input=script, text=True, check=True, stdout=subprocess.DEVNULL)


def main():
    if len(sys.argv) != 3:
        sys.exit("usage: case_to_rl.py CASE.json OUT.rl")
    bundle = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    materialize(bundle, Path(sys.argv[2]))
    print(f"{sys.argv[1]} -> {sys.argv[2]} ({bundle_kind(bundle)} bundle, {len(bundle.get('judgments', []))} judgments)")


if __name__ == "__main__":
    main()
