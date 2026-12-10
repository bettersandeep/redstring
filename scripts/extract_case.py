#!/usr/bin/env python3
"""
RedString Seed-to-Case Extractor (DuckDB Parquet -> RelateDB .rl + Browser WASM .json)

Starts from one or more seed accounts (a complaint, an alert, a police request) and pulls
a small investigable case out of a large Parquet transaction log:
  - forward-in-time K-hop expansion over (:Account)-[:SENT]->(:Account) edges (next.ts >= prev.ts)
  - amount-ratio filter from hop 2 on (money that moves on keeps a similar size)
  - supernode cap: accounts with more than --max-degree distinct counterparties are kept
    in the case but are never expanded (merchants, billers, payroll hubs)
  - hard --max-edges cap so the case loads in the browser WASM engine in under a second

The `Is Laundering` label is NEVER read during expansion. It is joined only after the
case edges are fixed, to annotate the output for evaluation.
"""

import argparse
import hashlib
import json
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import duckdb

sys.path.insert(0, str(Path(__file__).resolve().parent))
from daily_mule_scan import RELATE_BIN, synth_holder_name, write_cypher_seed  # noqa: E402


def load_edges(con, parquet: str):
    """Label-free edge table + per-account distinct-counterparty degree."""
    con.execute(f"""
        CREATE TABLE e AS
        SELECT file_row_number AS rid,
               "Account" AS src, "Account.1" AS dst,
               "From Bank" AS src_bank, "To Bank" AS dst_bank,
               epoch(strptime("Timestamp", '%Y/%m/%d %H:%M'))::BIGINT AS ts,
               "Timestamp" AS ts_str,
               "Amount Paid" AS amount, "Payment Currency" AS currency, "Payment Format" AS fmt
        FROM read_parquet('{parquet}', file_row_number = true)
        WHERE "Account" <> "Account.1" AND "Amount Paid" > 0
    """)
    con.execute("""
        CREATE TABLE deg AS
        SELECT acc, count(DISTINCT nb) AS degree FROM (
            SELECT src AS acc, dst AS nb FROM e UNION ALL SELECT dst, src FROM e
        ) GROUP BY acc
    """)


def auto_seed(con, max_degree: int) -> str:
    # Busiest sender that is not a supernode. Deterministic tie-break on id.
    row = con.execute("""
        SELECT e.src FROM e JOIN deg d ON d.acc = e.src
        WHERE d.degree <= ? GROUP BY e.src ORDER BY count(*) DESC, e.src LIMIT 1
    """, [max_degree]).fetchone()
    return row[0]


def expand(con, seeds, hops, max_degree, max_edges, rmin, rmax):
    con.execute("CREATE TABLE picked (rid BIGINT, hop INT)")
    # frontier: (acc, arrival ts, arrival amount). Seeds arrive at -inf with no amount.
    con.execute("CREATE TABLE frontier (acc VARCHAR, ts BIGINT, amount DOUBLE)")
    con.executemany("INSERT INTO frontier VALUES (?, NULL, NULL)", [[s] for s in seeds])
    hubs = set()
    for hop in range(1, hops + 1):
        left = max_edges - con.execute("SELECT count(*) FROM picked").fetchone()[0]
        if left <= 0:
            break
        con.execute(f"""
            INSERT INTO picked
            SELECT rid, {hop} FROM (
                SELECT DISTINCT e.rid, e.ts FROM frontier f JOIN e ON e.src = f.acc
                WHERE (f.ts IS NULL OR e.ts >= f.ts)
                  AND (f.amount IS NULL OR e.amount BETWEEN f.amount * {rmin} AND f.amount * {rmax})
                  AND e.rid NOT IN (SELECT rid FROM picked)
                ORDER BY e.ts, e.rid LIMIT {left}
            )
        """)
        # Next frontier: receivers of this hop's edges, minus supernodes (kept in case, not expanded).
        new_hubs = con.execute(f"""
            SELECT DISTINCT e.dst FROM picked p JOIN e USING (rid) JOIN deg d ON d.acc = e.dst
            WHERE p.hop = {hop} AND d.degree > {max_degree}
        """).fetchall()
        hubs |= {h[0] for h in new_hubs}
        con.execute(f"""
            CREATE OR REPLACE TABLE frontier AS
            SELECT e.dst AS acc, e.ts, e.amount FROM picked p JOIN e USING (rid) JOIN deg d ON d.acc = e.dst
            WHERE p.hop = {hop} AND d.degree <= {max_degree}
        """)
    return hubs - set(seeds)


def build_bundle(con, parquet, seeds, args, hubs, scan_ms, extract_ms):
    # Labels joined only now, after the edge set is fixed.
    rows = con.execute(f"""
        SELECT e.rid, e.src, e.dst, e.src_bank, e.dst_bank, e.ts, e.ts_str, e.amount, e.currency, e.fmt,
               p.hop, r."Is Laundering"
        FROM picked p JOIN e USING (rid)
        JOIN read_parquet('{parquet}', file_row_number = true) r ON r.file_row_number = e.rid
        ORDER BY e.ts, e.rid
    """).fetchall()
    deg = dict(con.execute("SELECT acc, degree FROM deg WHERE acc IN "
                           "(SELECT src FROM picked JOIN e USING (rid) UNION SELECT dst FROM picked JOIN e USING (rid))"
                           ).fetchall())
    accounts, txs = {}, []

    def acc(aid, bank):
        if aid not in accounts:
            accounts[aid] = {
                "id": aid, "bank_id": int(bank),
                "holder_name": synth_holder_name(aid, int(bank)),
                "account_age_days": 15 + (int(hashlib.md5(aid.encode()).hexdigest(), 16) % 900),
                "is_laundering_ground_truth": False, "total_in": 0.0, "total_out": 0.0,
            }
        return accounts[aid]

    for s in seeds:
        b = con.execute("SELECT any_value(src_bank) FROM e WHERE src = ?", [s]).fetchone()[0]
        acc(s, b or 0)
    for rid, src, dst, sb, db, ts, ts_str, amt, cur, fmt, hop, lab in rows:
        a, b = acc(src, sb), acc(dst, db)
        a["total_out"] += float(amt)
        b["total_in"] += float(amt)
        if lab == 1:
            a["is_laundering_ground_truth"] = b["is_laundering_ground_truth"] = True
        txs.append({
            "tx_id": f"TX-R{rid}", "from_id": src, "to_id": dst, "amount": round(float(amt), 2),
            "currency": cur, "payment_format": fmt, "ts": int(ts), "ts_str": ts_str,
            "is_laundering": lab == 1,
        })
    for a in accounts.values():
        a["total_in"], a["total_out"] = round(a["total_in"], 2), round(a["total_out"], 2)

    total_rows = con.execute(f"SELECT count(*) FROM read_parquet('{parquet}')").fetchone()[0]
    return {
        "meta": {
            "case_id": "CASE-SEED-" + "-".join(seeds)[:40],
            "title": f"Seed-to-Case: {', '.join(seeds)} ({args.hops}-hop forward, supernode cap {args.max_degree})",
            "source_parquet": Path(parquet).name,
            "total_parquet_rows_scanned": int(total_rows),
            "seeds": seeds,
            "hops": args.hops,
            "max_degree": args.max_degree,
            "max_edges": args.max_edges,
            "amount_ratio": [args.amount_ratio_min, args.amount_ratio_max],
            "supernodes_skipped": len(hubs),
            "supernodes": sorted(hubs, key=lambda h: -deg.get(h, 0))[:20],
            "edge_cap_hit": len(txs) >= args.max_edges,
            "duckdb_scan_ms": scan_ms,
            "extract_ms": extract_ms,
            "account_count": len(accounts),
            "tx_count": len(txs),
            "ground_truth_laundering_txs": sum(t["is_laundering"] for t in txs),
            "label_note": "Is Laundering was not read during expansion; it is joined after extraction for evaluation only.",
            "synthetic_infra_note": "Transactions are real IBM AMLworld HI-Small rows; holder names and account ages are deterministically synthesized.",
            "generated_at": datetime.now(timezone.utc).isoformat(),
        },
        "accounts": list(accounts.values()),
        "transactions": txs,
        "devices": [],
        "ips": [],
        "infra_links": [],
    }


def main():
    p = argparse.ArgumentParser(description="Seed-to-Case Extractor (Parquet -> Relate .rl + browser .json)")
    p.add_argument("--parquet", default="data/raw/ibm_hi_small_0.parquet")
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--seed", help="comma-separated account IDs, e.g. 8000F48B0")
    g.add_argument("--auto-seed", action="store_true", help="pick the busiest non-supernode sender")
    p.add_argument("--hops", type=int, default=3)
    p.add_argument("--max-degree", type=int, default=200, help="supernode cap (distinct counterparties)")
    p.add_argument("--max-edges", type=int, default=2500)
    p.add_argument("--amount-ratio-min", type=float, default=0.5)
    p.add_argument("--amount-ratio-max", type=float, default=1.15)
    p.add_argument("--out-rl", default="data/cases/extracted_case.rl")
    p.add_argument("--out-json", default="data/cases/extracted_case.json")
    args = p.parse_args()
    if not 1 <= args.hops <= 4:
        p.error("--hops must be 1..4")
    if args.max_degree < 1 or args.max_edges < 1:
        p.error("--max-degree and --max-edges must be positive")
    if not 0 < args.amount_ratio_min <= args.amount_ratio_max:
        p.error("need 0 < --amount-ratio-min <= --amount-ratio-max")

    t0 = time.time()
    con = duckdb.connect(":memory:")
    print(f"[1/4] Loading {args.parquet} into DuckDB (label-free edges + degrees)...")
    load_edges(con, args.parquet)
    scan_ms = round((time.time() - t0) * 1000, 1)

    if args.auto_seed:
        seeds = [auto_seed(con, args.max_degree)]
    else:
        seeds = [s.strip() for s in args.seed.split(",") if s.strip()]
        known = {r[0] for r in con.execute("SELECT acc FROM deg WHERE acc IN (SELECT unnest(?))", [seeds]).fetchall()}
        missing = [s for s in seeds if s not in known]
        if missing:
            p.error(f"seed account(s) not in Parquet: {', '.join(missing)}")
    print(f"      {scan_ms}ms | seeds: {', '.join(seeds)}")

    t1 = time.time()
    print(f"[2/4] Expanding {args.hops} hops forward in time (cap degree<={args.max_degree}, edges<={args.max_edges})...")
    hubs = expand(con, seeds, args.hops, args.max_degree, args.max_edges, args.amount_ratio_min, args.amount_ratio_max)
    extract_ms = round((time.time() - t1) * 1000, 1)
    bundle = build_bundle(con, args.parquet, seeds, args, hubs, scan_ms, extract_ms)
    m = bundle["meta"]
    print(f"      {extract_ms}ms -> {m['account_count']} accounts, {m['tx_count']} txs, "
          f"{m['supernodes_skipped']} supernodes not expanded, edge cap hit: {m['edge_cap_hit']}")

    out_rl, out_json = Path(args.out_rl), Path(args.out_json)
    out_rl.parent.mkdir(parents=True, exist_ok=True)
    out_json.parent.mkdir(parents=True, exist_ok=True)
    print(f"[3/4] Materializing RelateDB store {out_rl}...")
    if out_rl.exists():
        out_rl.unlink()
    cypher = out_rl.with_suffix(".cypher")
    write_cypher_seed(bundle, cypher)
    with open(cypher, encoding="utf-8") as f:
        subprocess.run([RELATE_BIN, "query", "-d", str(out_rl), "--durability-mode", "everysecond"],
                       stdin=f, check=True, stdout=subprocess.DEVNULL)
    cypher.unlink()

    print(f"[4/4] Writing browser case bundle {out_json}...")
    out_json.write_text(json.dumps(bundle), encoding="utf-8")
    print(f"DONE in {time.time() - t0:.1f}s | {out_rl} ({out_rl.stat().st_size // 1024} KB) | "
          f"{out_json} ({out_json.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
