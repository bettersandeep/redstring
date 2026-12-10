#!/usr/bin/env python3
"""RelateDB .rl -> case JSON the browser opens (mule or ICIJ format), judgments included.

Reverse of scripts/case_to_rl.py. Works on any RedString store: one built by case_to_rl
(the (:CaseMeta) node restores meta and the bundle format) or one from the pipeline scripts
(format is guessed: :SENT edges mean a mule bundle, anything else an ICIJ bundle).

Every (:Judgment)-[:DECIDED]->(target) becomes a `judgments` entry; [:SAME_AS] edges come
back as ordinary edges (an infra_links triple in the mule format, a relationship in ICIJ).

Usage: python3 scripts/rl_to_case.py case.rl out.json
"""

import json
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from daily_mule_scan import RELATE_BIN  # noqa: E402

JUDGMENT_KEYS = ("id", "actor", "status", "note", "cites", "target_id", "created_at")
SKIP = "NOT n:Judgment AND NOT n:CaseMeta"


def query(db: Path, q: str) -> list:
    proc = subprocess.run([RELATE_BIN, "--read-only", "--max-rows", "0", "-d", str(db), "--json", q],
                          capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.strip() or f"relate exit {proc.returncode}")
    return json.loads(proc.stdout).get("data", [])


def read_case(db: Path) -> dict:
    meta_rows = query(db, "MATCH (m:CaseMeta) RETURN m.format AS format, m.json AS json LIMIT 1")
    rest = json.loads(meta_rows[0]["json"]) if meta_rows else {}
    edges_key = rest.pop("_edges_key", "relationships")
    nodes = query(db, f"MATCH (n) WHERE {SKIP} RETURN labels(n)[0] AS label, properties(n) AS p")
    edges = query(db, "MATCH (a)-[r]->(b) WHERE NOT a:Judgment "
                      "RETURN a.id AS f, type(r) AS type, properties(r) AS p, b.id AS t")
    if meta_rows:
        kind = meta_rows[0]["format"]
    else:
        kind = "mule" if any(e["type"] == "SENT" for e in edges) else "icij"

    out = dict(rest)
    if kind == "mule":
        out.update(accounts=[], transactions=[], devices=[], ips=[], infra_links=[])
        for n in nodes:
            p = n["p"]
            if n["label"] == "Account":
                if "is_laundering_gt" in p:
                    p["is_laundering_ground_truth"] = p.pop("is_laundering_gt")
                out["accounts"].append(p)
            elif n["label"] == "Device":
                out["devices"].append(p)
            elif n["label"] == "IPSubnet":
                p.pop("id", None)
                out["ips"].append(p)
        for e in edges:
            if e["type"] == "SENT":
                out["transactions"].append({"from_id": e["f"], "to_id": e["t"], **e["p"]})
            else:
                out["infra_links"].append([e["f"], e["type"], e["t"]])
        out["transactions"].sort(key=lambda t: (t.get("ts") or 0, str(t.get("tx_id"))))
    else:
        out["nodes"] = [{"id": n["p"].get("id"), "label": n["label"],
                         **{k: v for k, v in n["p"].items() if k != "id"}} for n in nodes]
        out[edges_key] = [{"from_id": e["f"], "to_id": e["t"], "type": e["type"], **e["p"]} for e in edges]

    judgments = []
    for r in query(db, "MATCH (j:Judgment)-[:DECIDED]->(t) "
                       "RETURN properties(j) AS p, t.id AS target ORDER BY j.created_at, j.id"):
        p = r["p"]
        if p.pop("derived_from", None) == "proactive_scan":
            continue  # case_to_rl stamped it from proactive_scan, which the meta already restores
        j = {k: p.pop(k, None) for k in JUDGMENT_KEYS if k != "target_id"}
        j["cites"] = j["cites"] or []
        j["target_id"] = r["target"]
        judgments.append({**j, **p})  # extra properties (detectors, run_at, ...) are kept
    if judgments:
        out["judgments"] = judgments
    return out


def main():
    if len(sys.argv) != 3:
        sys.exit("usage: rl_to_case.py CASE.rl OUT.json")
    case = read_case(Path(sys.argv[1]))
    Path(sys.argv[2]).write_text(json.dumps(case), encoding="utf-8")
    n_nodes = len(case.get("accounts", case.get("nodes", [])))
    print(f"{sys.argv[1]} -> {sys.argv[2]} ({n_nodes} nodes, {len(case.get('judgments', []))} judgments)")


if __name__ == "__main__":
    main()
