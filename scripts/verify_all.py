#!/usr/bin/env python3
"""Verify every RedString case artifact opens in Relate and its Cypher queries run.

Checks:
  1. data/cases/mule_daily_case.rl: the 4 mule detectors + (:Judgment)-[:DECIDED]->(:Account) audit query.
  2. data/cases/icij_offshore_case.rl: real ICIJ intermediary and officer queries.
  3. data/cases/sar-vault: opens as a Relate Markdown Vault and returns the same Judgment->Account links.
  4. data/cases/blind_scan_case.rl: scored :Account nodes (risk_score/risk_tier) and PREDICTED_HIGH_RISK Judgments.
  5. data/cases/extracted_case.rl: Seed-to-Case output opens and its :SENT edges are forward in time from the seeds.
  6. Blind triage v2: triage code never names the label column; committed results JSON is complete.
  6. Round trip: mule_case.json and icij_case.json, each with an analyst and an agent (:Judgment) and a [:SAME_AS]
     merge added, go JSON -> .rl (case_to_rl.py) -> JSON (rl_to_case.py) with nothing lost.
     data/cases/agent_roundtrip_case.rl (docs/mcp-session.md) holds the analyst and agent judgments, and
     agent_roundtrip_case.json is exactly rl_to_case.py of it.
Exit 0 on full pass, 1 on any failure.
"""

import json
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from case_to_rl import materialize  # noqa: E402
from csv_to_rl import convert  # noqa: E402
from daily_mule_scan import DETECTORS, RELATE_BIN  # noqa: E402
import blind_triage_v2  # noqa: E402
from rl_to_case import read_case  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
MULE_RL = ROOT / "data/cases/mule_daily_case.rl"
ICIJ_RL = ROOT / "data/cases/icij_offshore_case.rl"
VAULT = ROOT / "data/cases/sar-vault"
BLIND_RL = ROOT / "data/cases/blind_scan_case.rl"
EXTRACT_RL = ROOT / "data/cases/extracted_case.rl"
BLIND_V2_JSON = ROOT / "data/cases/blind_triage_v2.json"
# bundle, judgment target, [:SAME_AS] partner (None: the real BIGLAND ENTREPRISES INC. officer)
ROUNDTRIP = {
    "mule": (ROOT / "web/public/data/mule_case.json", "MULE-HUB1", "MULE-L2B"),
    "icij": (ROOT / "web/public/data/icij_case.json", "12177699", None),
}
PAYMENTS_CSV = ROOT / "data/demo/demo_payments.csv"
PAYMENTS_RL = ROOT / "data/cases/demo_payments.rl"
AGENT_RL = ROOT / "data/cases/agent_roundtrip_case.rl"
AGENT_JSON = ROOT / "data/cases/agent_roundtrip_case.json"
AGENT_Q = ("MATCH (j:Judgment)-[:DECIDED]->(t {id: 'MULE-HUB1'}) WHERE j.actor IN ['analyst', 'agent:claude'] "
           "AND size(j.cites) > 0 RETURN DISTINCT j.actor AS actor")
EXTRACT_QUERIES = {
    "extracted_sent_edges": "MATCH (a:Account)-[t:SENT]->(b:Account) RETURN a.id AS src, b.id AS dst, t.ts AS ts LIMIT 10",
    "extracted_forward_2hop": "MATCH (a:Account)-[t1:SENT]->(b:Account)-[t2:SENT]->(c:Account) WHERE t2.ts >= t1.ts "
                              "RETURN a.id AS a, b.id AS b, c.id AS c LIMIT 10",
}
BLIND_QUERIES = {
    "blind_scored_accounts": "MATCH (a:Account) WHERE a.risk_score IS NOT NULL AND a.risk_tier IS NOT NULL "
                             "RETURN a.id AS id, a.risk_score AS score ORDER BY score DESC LIMIT 10",
    "blind_predicted_high_risk": "MATCH (j:Judgment {actor: 'blind-risk-scorer', status: 'PREDICTED_HIGH_RISK'})"
                                 "-[:DECIDED]->(a:Account {risk_tier: 'HIGH'}) RETURN j.id AS judgment, a.id AS account",
}
VAULT_FLAGS = ["--snapshot-format", "markdown", "--markdown-body-properties", "text"]

JUDGMENT_Q = "MATCH (j:Judgment)-[:DECIDED]->(a:Account) RETURN j.name AS judgment, a.name AS account ORDER BY judgment"
MULE_JUDGMENT_Q = "MATCH (j:Judgment)-[:DECIDED]->(a:Account) RETURN j.id AS judgment, a.id AS account ORDER BY judgment"
ICIJ_QUERIES = {
    "icij_top_intermediaries": """
        MATCH (i:Intermediary)-[:INTERMEDIARY_OF]->(e:Entity)
        RETURN i.id AS id, i.name AS intermediary, count(e) AS entities, collect(DISTINCT e.jurisdiction)[0..5] AS jurisdictions
        ORDER BY entities DESC LIMIT 10
    """,
    "icij_officer_entities": """
        MATCH (o:Officer)-[:OFFICER_OF]->(e:Entity)
        RETURN o.id AS id, o.name AS officer, count(e) AS entities ORDER BY entities DESC LIMIT 10
    """,
    "icij_officer_to_intermediary_2hop": """
        MATCH (o:Officer)-[:OFFICER_OF]->(e:Entity)<-[:INTERMEDIARY_OF]-(i:Intermediary)
        RETURN o.name AS officer, e.name AS entity, i.name AS intermediary LIMIT 10
    """,
    # scripts/embed_case.py: n.emb + VECTOR index rs_vec, n.search_text + FULLTEXT index rs_text
    "icij_vector_index": """
        MATCH (s:Officer) WHERE s.emb IS NOT NULL WITH s LIMIT 1
        CALL db.index.vector.queryNodes('rs_vec', 5, s.emb) YIELD node, score RETURN node.id AS id, score
    """,
    "icij_fulltext_index": "CALL db.index.fulltext.queryNodes('rs_text', 'nominees') YIELD node, score RETURN node.id AS id, score",
}
MULE_SEMANTIC_QUERIES = {
    "mule_vector_index": """
        MATCH (s:Device) WHERE s.emb IS NOT NULL WITH s LIMIT 1
        CALL db.index.vector.queryNodes('rs_vec', 5, s.emb) YIELD node, score RETURN node.id AS id, score
    """,
    "mule_fulltext_index": "CALL db.index.fulltext.queryNodes('rs_text', 'rooted') YIELD node, score RETURN node.id AS id, score",
}

failures = []


def query(db: Path, q: str, extra=()) -> list:
    proc = subprocess.run([RELATE_BIN, *extra, "-d", str(db), "--json", q], capture_output=True, text=True)
    if proc.returncode != 0:
        raise RuntimeError(proc.stderr.strip() or f"relate exit {proc.returncode}")
    return json.loads(proc.stdout).get("data", [])


def check(name: str, db: Path, q: str, extra=(), min_rows=1):
    try:
        rows = query(db, q, extra)
    except Exception as e:  # report every failure, keep going
        failures.append(name)
        print(f"  FAIL {name}: {e}")
        return []
    if len(rows) < min_rows:
        failures.append(name)
        print(f"  FAIL {name}: {len(rows)} rows (expected >= {min_rows})")
    else:
        print(f"  PASS {name}: {len(rows)} rows")
    return rows


def require_file(path: Path) -> bool:
    if path.exists():
        return True
    failures.append(str(path))
    print(f"  FAIL missing {path.relative_to(ROOT)}")
    return False


def check_blind_v2():
    import inspect
    m = blind_triage_v2
    leaks = [f.__name__ for f in (m.windows, m.load_window, m.rank_v2, m.rank_v1, m.rank_random, m.case_accounts,
                                  m.triage_all) if "Is Laundering" in inspect.getsource(f)] + \
            (["KEPT"] if "Is Laundering" in m.KEPT else [])
    if leaks:
        failures.append("blind_v2_label_isolation")
        print(f"  FAIL blind_v2_label_isolation: label column named in {leaks}")
    else:
        print("  PASS blind_v2_label_isolation: triage code never names the label column")
    if not require_file(BLIND_V2_JSON):
        return
    d = json.loads(BLIND_V2_JSON.read_text())
    ok = all(k in d.get(p, {}).get("methods", {}) for p in ("pooled_primary", "pooled_all")
             for k in ("v2", "v1", "random_all", "random_eligible")) and len(d.get("per_window", [])) == 5
    if ok:
        print("  PASS blind_v2_results: pooled and per-window metrics present for v2, v1 and random")
    else:
        failures.append("blind_v2_results")
        print("  FAIL blind_v2_results: blind_triage_v2.json is incomplete")
def _canon(v):
    """Order-free, null-free form of a bundle, so two bundles compare by content."""
    if isinstance(v, dict):
        return {k: _canon(x) for k, x in v.items() if x is not None}
    if isinstance(v, list):
        items = [_canon(x) for x in v]
        if all(isinstance(x, (dict, list)) for x in items):
            items.sort(key=lambda x: json.dumps(x, sort_keys=True))
        return items
    return v


def check_roundtrip(name: str, src: Path, target: str, same_as):
    bundle = json.loads(src.read_text(encoding="utf-8"))
    if same_as is None:
        same_as = next(n["id"] for n in bundle["nodes"] if n["name"] == "BIGLAND ENTREPRISES INC.")
    if "accounts" in bundle:
        bundle["infra_links"].append([target, "SAME_AS", same_as])
    else:
        bundle["relationships"].append({"from_id": target, "to_id": same_as, "type": "SAME_AS"})
    bundle["judgments"] = [
        {"id": f"RT-ANALYST-{target}", "actor": "analyst", "status": "CONFIRMED_MULE",
         "note": "it's a \"test\"; line\nbreak", "cites": [target], "target_id": target,
         "created_at": "2026-12-10T00:00:00Z"},
        {"id": f"RT-AGENT-{target}", "actor": "agent:claude", "status": "SUSPICIOUS", "note": "agent view",
         "cites": [target, same_as], "target_id": same_as, "created_at": "2026-12-10T00:01:00Z"},
    ]
    try:
        with tempfile.TemporaryDirectory() as tmp:
            rl = Path(tmp) / f"{name}.rl"
            materialize(bundle, rl)
            back = read_case(rl)
    except Exception as e:  # report every failure, keep going
        failures.append(f"roundtrip_{name}")
        print(f"  FAIL roundtrip_{name}: {e}")
        return
    want, got = _canon(bundle), _canon(back)
    diff = sorted(k for k in set(want) | set(got) if want.get(k) != got.get(k))
    if diff:
        failures.append(f"roundtrip_{name}")
        print(f"  FAIL roundtrip_{name}: differs in {', '.join(diff)}")
        return
    nodes = len(bundle.get("accounts", bundle.get("nodes", [])))
    edges = sum(len(bundle.get(k, [])) for k in ("transactions", "infra_links", "relationships"))
    print(f"  PASS roundtrip_{name}: {nodes} nodes, {edges} edges (incl. [:SAME_AS]), "
          f"{len(bundle['judgments'])} judgments, meta identical")


def main():
    if not Path(RELATE_BIN).exists():
        print(f"FAIL relate CLI not found at {RELATE_BIN}")
        return 1

    print(f"[1/8] {MULE_RL.relative_to(ROOT)}")
    mule_links = []
    if require_file(MULE_RL):
        for name, q in DETECTORS.items():
            check(name, MULE_RL, q, ["--read-only"])
        mule_links = check("judgment_audit_trail", MULE_RL, MULE_JUDGMENT_Q, ["--read-only"])
        for name, q in MULE_SEMANTIC_QUERIES.items():
            check(name, MULE_RL, q, ["--read-only"])

    print(f"[2/8] {ICIJ_RL.relative_to(ROOT)}")
    if require_file(ICIJ_RL):
        for name, q in ICIJ_QUERIES.items():
            check(name, ICIJ_RL, q, ["--read-only"])

    print(f"[3/8] {VAULT.relative_to(ROOT)} (Relate Markdown Vault)")
    if require_file(VAULT):
        vault_links = check("vault_judgment_decided_account", VAULT, JUDGMENT_Q, VAULT_FLAGS)
        if [tuple(r.values()) for r in vault_links] != [tuple(r.values()) for r in mule_links]:
            failures.append("vault_matches_rl")
            print(f"  FAIL vault_matches_rl: vault has {len(vault_links)} links, .rl has {len(mule_links)}")
        else:
            print(f"  PASS vault_matches_rl: {len(vault_links)} Judgment->Account links identical to .rl")

    print(f"[4/8] {BLIND_RL.relative_to(ROOT)} (blind risk scan)")
    if require_file(BLIND_RL):
        for name, q in BLIND_QUERIES.items():
            check(name, BLIND_RL, q, ["--read-only"])

    print(f"[5/8] {EXTRACT_RL.relative_to(ROOT)} (seed-to-case extract)")
    if require_file(EXTRACT_RL):
        for name, q in EXTRACT_QUERIES.items():
            check(name, EXTRACT_RL, q, ["--read-only"])

    print("[6/8] blind triage v2 (label isolation + results JSON)")
    check_blind_v2()
    print("[7/8] case JSON -> .rl -> case JSON round trip (judgments + [:SAME_AS])")
    for name, (src, target, same_as) in ROUNDTRIP.items():
        if require_file(src):
            check_roundtrip(name, src, target, same_as)
    if require_file(AGENT_RL) and require_file(AGENT_JSON):
        check("agent_roundtrip_analyst_and_agent_judgments", AGENT_RL, AGENT_Q, ["--read-only"], min_rows=2)
        if _canon(read_case(AGENT_RL)) == _canon(json.loads(AGENT_JSON.read_text(encoding="utf-8"))):
            print("  PASS agent_roundtrip_json_matches_rl")
        else:
            failures.append("agent_roundtrip_json_matches_rl")
            print("  FAIL agent_roundtrip_json_matches_rl: rerun scripts/rl_to_case.py")

    print(f"[8/8] {PAYMENTS_RL.relative_to(ROOT)} (synthetic payments, same graph as the browser's CSV import)")
    if require_file(PAYMENTS_CSV) and require_file(PAYMENTS_RL):
        with tempfile.TemporaryDirectory() as tmp:
            want = list(convert(PAYMENTS_CSV, Path(tmp) / "a.csv", Path(tmp) / "s.csv"))[:2]
        got = query(PAYMENTS_RL, "MATCH (a:Account) WITH count(a) AS n MATCH ()-[t:SENT]->() RETURN n, count(t) AS e", ["--read-only"])
        if got and [got[0]["n"], got[0]["e"]] == want:
            print(f"  PASS demo_payments_matches_csv: {want[0]} accounts, {want[1]} transfers")
        else:
            failures.append("demo_payments_matches_csv")
            print(f"  FAIL demo_payments_matches_csv: .rl {got}, CSV {want}; rerun scripts/csv_to_rl.py")

    if failures:
        print(f"\nFAILED {len(failures)} check(s): {', '.join(failures)}")
        return 1
    print("\nALL CHECKS PASSED")
    return 0


if __name__ == "__main__":
    sys.exit(main())
