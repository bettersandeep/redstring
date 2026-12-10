#!/usr/bin/env python3
"""Blind (label-free) mule triage v2 and its one-shot evaluation.

Rules: data/cases/blind_triage_v2_protocol.md (pre-registered before any label read).
Triage functions (load_window, rank_v2, rank_v1, rank_random, case_accounts) never name the label column.
All ranked lists are frozen (and hashed) before evaluate() opens the label column.

Usage:
  python3 scripts/blind_triage_v2.py [--parquet data/raw/ibm_hi_small_0.parquet]
Writes data/cases/blind_triage_v2.json. The Markdown report is written by hand from that JSON.
"""

import argparse
import hashlib
import json
import math
from datetime import datetime, timedelta, timezone
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
K = 100
DEG_MIN, DEG_MAX = 2, 15
DWELL_MAX = 3600
SUPERNODE_CAP = 50
WINDOW_HOURS = 72
DATA_START = datetime(2022, 9, 1, tzinfo=timezone.utc)
PRIMARY_MIN_EDGES = 10_000
KEPT = "\"Account\" <> \"Account.1\" AND \"Amount Paid\" > 0 AND \"Amount Received\" > 0"


def windows(con, parquet: str) -> list:
    last = con.execute(f"SELECT max(\"Timestamp\") FROM read_parquet('{parquet}')").fetchone()[0]
    last = datetime.strptime(last, "%Y/%m/%d %H:%M").replace(tzinfo=timezone.utc)
    out, start = [], DATA_START
    while start < last:
        out.append((start.strftime("%Y/%m/%d %H:%M"), (start + timedelta(hours=WINDOW_HOURS)).strftime("%Y/%m/%d %H:%M")))
        start += timedelta(hours=WINDOW_HOURS)
    return out


def load_window(con, parquet: str, lo: str, hi: str) -> int:
    """Kept edges of one window, explicit label-free columns only."""
    con.execute(f"""
        CREATE OR REPLACE TEMP TABLE w AS
        SELECT file_row_number AS rn,
               epoch(strptime("Timestamp", '%Y/%m/%d %H:%M'))::BIGINT AS ts,
               "Account" AS from_acc, "Account.1" AS to_acc,
               "Amount Received" AS amt_recv, "Receiving Currency" AS recv_cur,
               "Amount Paid" AS amt_paid, "Payment Currency" AS pay_cur
        FROM read_parquet('{parquet}', file_row_number = true)
        WHERE "Timestamp" >= '{lo}' AND "Timestamp" < '{hi}' AND {KEPT}
    """)
    con.execute("""
        CREATE OR REPLACE TEMP TABLE deg AS
        SELECT acc, count(DISTINCT cp) AS deg
        FROM (SELECT from_acc AS acc, to_acc AS cp FROM w UNION ALL SELECT to_acc, from_acc FROM w) GROUP BY acc
    """)
    return con.execute("SELECT count(*) FROM w").fetchone()[0]


def rank_v2(con) -> tuple:
    """Returns (top-K rows, eligible account ids). Protocol section 'v2 triage rules'."""
    con.execute(f"""
        CREATE OR REPLACE TEMP TABLE v2 AS
        WITH cand AS (SELECT acc, deg FROM deg WHERE deg BETWEEN {DEG_MIN} AND {DEG_MAX}),
        ins AS (SELECT to_acc AS acc, ts, from_acc AS cp, amt_recv AS amt, recv_cur AS cur
                FROM w WHERE to_acc IN (SELECT acc FROM cand)),
        outs AS (SELECT rn, from_acc AS acc, ts, to_acc AS cp, amt_paid AS amt, pay_cur AS cur
                 FROM w WHERE from_acc IN (SELECT acc FROM cand)),
        relay AS (SELECT o.rn, o.acc, any_value(o.amt) AS amt, min(o.ts - i.ts) AS dwell
                  FROM outs o JOIN ins i ON i.acc = o.acc AND i.cur = o.cur AND i.cp <> o.cp
                   AND o.ts - i.ts BETWEEN 0 AND {DWELL_MAX}
                  GROUP BY o.rn, o.acc),
        r AS (SELECT acc, sum(amt) AS relay_amt, count(*) AS n_relay, min(dwell) AS min_dwell FROM relay GROUP BY acc),
        tot_out AS (SELECT acc, sum(amt) AS out_amt FROM outs GROUP BY acc),
        ic AS (SELECT acc, cur, sum(amt) AS v FROM ins GROUP BY ALL),
        oc AS (SELECT acc, cur, sum(amt) AS v FROM outs GROUP BY ALL),
        pt AS (SELECT coalesce(ic.acc, oc.acc) AS acc,
                      sum(least(coalesce(ic.v, 0), coalesce(oc.v, 0))) / sum(greatest(coalesce(ic.v, 0), coalesce(oc.v, 0))) AS pt_ratio
               FROM ic FULL OUTER JOIN oc ON ic.acc = oc.acc AND ic.cur = oc.cur GROUP BY 1)
        SELECT r.acc, cand.deg, pt.pt_ratio, r.relay_amt / tot_out.out_amt AS relay_share,
               pt.pt_ratio * r.relay_amt / tot_out.out_amt AS score, r.n_relay, r.min_dwell
        FROM r JOIN cand USING (acc) JOIN tot_out USING (acc) JOIN pt USING (acc)
    """)
    top = con.execute(f"""
        SELECT acc, deg, pt_ratio, relay_share, score, n_relay, min_dwell FROM v2
        ORDER BY score DESC, n_relay DESC, min_dwell ASC, md5(acc) ASC LIMIT {K}
    """).fetchall()
    cols = ("acc", "deg", "pt_ratio", "relay_share", "score", "n_relay", "min_dwell")
    eligible = [r[0] for r in con.execute("SELECT acc FROM v2").fetchall()]
    return [dict(zip(cols, r)) for r in top], eligible


def rank_v1(con) -> list:
    """v1 rule from daily_mule_scan.blind_triage, on the same window, top K."""
    return [r[0] for r in con.execute(f"""
        WITH i AS (SELECT to_acc AS acc, sum(amt_paid) AS total_in, count(*) AS in_cnt,
                          count(DISTINCT from_acc) AS us, min(ts) AS first_in FROM w GROUP BY 1),
             o AS (SELECT from_acc AS acc, sum(amt_paid) AS total_out, count(*) AS out_cnt,
                          count(DISTINCT to_acc) AS ur, min(ts) AS first_out FROM w GROUP BY 1)
        SELECT acc FROM i JOIN o USING (acc)
        WHERE total_out / NULLIF(total_in, 0) BETWEEN 0.70 AND 1.08 AND in_cnt >= 2 AND out_cnt >= 2
        ORDER BY us + ur DESC, in_cnt + out_cnt DESC,
                 CASE WHEN first_out >= first_in THEN first_out - first_in END NULLS LAST, acc
        LIMIT {K}
    """).fetchall()]


def rank_random(ids: list, window_start: str) -> list:
    return sorted(ids, key=lambda a: hashlib.md5(f"{a}:{window_start}".encode()).hexdigest())[:K]


def case_accounts(con, seeds: list) -> list:
    """Seeds + hop-1 (all edges) + hop-2 forward from hop-1 receivers under the supernode cap."""
    if not seeds:
        return []
    con.execute("CREATE OR REPLACE TEMP TABLE s (acc VARCHAR)")
    con.executemany("INSERT INTO s VALUES (?)", [(a,) for a in seeds])
    return [r[0] for r in con.execute(f"""
        WITH h1 AS (SELECT from_acc AS acc FROM w WHERE to_acc IN (SELECT acc FROM s)
                    UNION SELECT to_acc FROM w WHERE from_acc IN (SELECT acc FROM s)),
             b AS (SELECT to_acc AS acc, min(ts) AS t0 FROM w WHERE from_acc IN (SELECT acc FROM s) GROUP BY 1),
             h2 AS (SELECT w.to_acc AS acc FROM w JOIN b ON w.from_acc = b.acc AND w.ts >= b.t0
                    JOIN deg ON deg.acc = b.acc WHERE deg.deg <= {SUPERNODE_CAP})
        SELECT acc FROM s UNION SELECT acc FROM h1 UNION SELECT acc FROM h2
    """).fetchall()]


def triage_all(parquet: str) -> list:
    import duckdb  # lazy: verify_all imports this module without duckdb
    con = duckdb.connect(":memory:")
    frozen = []
    for lo, hi in windows(con, parquet):
        n_edges = load_window(con, parquet, lo, hi)
        all_accs = [r[0] for r in con.execute("SELECT acc FROM deg").fetchall()]
        top, eligible = rank_v2(con)
        v2_ids = [r["acc"] for r in top]
        frozen.append({
            "window_start": lo, "window_end": hi, "edges": n_edges, "accounts": len(all_accs),
            "primary": n_edges >= PRIMARY_MIN_EDGES, "eligible": len(eligible),
            "v2_top": top,
            "lists": {"v2": v2_ids, "v1": rank_v1(con), "random_all": rank_random(all_accs, lo),
                      "random_eligible": rank_random(eligible, lo)},
            "case": case_accounts(con, v2_ids),
        })
        print(f"  {lo}: {n_edges:,} edges, {len(all_accs):,} accounts, {len(eligible):,} eligible, "
              f"case {len(frozen[-1]['case']):,} accounts")
    return frozen


def wilson(k: int, n: int, z: float = 1.96) -> list:
    if n == 0:
        return [None, None]
    p = k / n
    d = 1 + z * z / n
    c = (p + z * z / (2 * n)) / d
    h = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d
    return [max(0.0, c - h), min(1.0, c + h)]


def metrics(tp: int, flagged: int, pos: int, base: float) -> dict:
    p = tp / flagged if flagged else None
    ci = wilson(tp, flagged)
    return {"flagged": flagged, "tp": tp, "positives": pos,
            "precision": p, "precision_ci": ci,
            "recall": tp / pos if pos else None, "recall_ci": wilson(tp, pos),
            "lift": p / base if p is not None and base else None,
            "lift_ci": [c / base for c in ci] if base and ci[0] is not None else [None, None]}


def evaluate(parquet: str, frozen: list) -> dict:
    """The only function that reads the label column. Runs after every list is frozen."""
    import duckdb  # lazy: verify_all imports this module without duckdb
    con = duckdb.connect(":memory:")
    methods = list(frozen[0]["lists"]) + ["case"]
    per_window = []
    for fw in frozen:
        pos = {r[0] for r in con.execute(f"""
            SELECT "Account" FROM read_parquet('{parquet}')
            WHERE "Timestamp" >= '{fw['window_start']}' AND "Timestamp" < '{fw['window_end']}' AND {KEPT} AND "Is Laundering" = 1
            UNION SELECT "Account.1" FROM read_parquet('{parquet}')
            WHERE "Timestamp" >= '{fw['window_start']}' AND "Timestamp" < '{fw['window_end']}' AND {KEPT} AND "Is Laundering" = 1
        """).fetchall()}
        base = len(pos) / fw["accounts"]
        lists = {**fw["lists"], "case": fw["case"]}
        tps = {m: sum(1 for a in lists[m] if a in pos) for m in methods}
        for row in fw["v2_top"]:
            row["is_laundering_gt"] = row["acc"] in pos
        per_window.append({
            "window_start": fw["window_start"], "window_end": fw["window_end"], "primary": fw["primary"],
            "edges": fw["edges"], "accounts": fw["accounts"], "positives": len(pos), "base_rate": base,
            "eligible": fw["eligible"],
            "raw": {m: [tps[m], len(lists[m])] for m in methods},
            "methods": {m: metrics(tps[m], len(lists[m]), len(pos), base) for m in methods},
        })

    def pool(ws):
        n_acc = sum(w["accounts"] for w in ws)
        n_pos = sum(w["positives"] for w in ws)
        base = n_pos / n_acc
        return {"windows": [w["window_start"] for w in ws], "accounts": n_acc, "positives": n_pos, "base_rate": base,
                "methods": {m: metrics(sum(w["raw"][m][0] for w in ws), sum(w["raw"][m][1] for w in ws), n_pos, base)
                            for m in methods}}

    return {"per_window": per_window,
            "pooled_primary": pool([w for w in per_window if w["primary"]]),
            "pooled_all": pool(per_window)}


def main():
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--parquet", default=str(ROOT / "data/raw/ibm_hi_small_0.parquet"))
    ap.add_argument("--out", default=str(ROOT / "data/cases/blind_triage_v2.json"))
    args = ap.parse_args()

    print("[1/2] Label-free triage (v2, v1, random) on every pre-registered window...")
    frozen = triage_all(args.parquet)
    digest = hashlib.sha256(json.dumps([{**f["lists"], "case": f["case"]} for f in frozen],
                                       sort_keys=True).encode()).hexdigest()
    print(f"      frozen lists sha256 {digest}")

    print("[2/2] One-shot evaluation against held-out labels...")
    ev = evaluate(args.parquet, frozen)
    for name in ("pooled_primary", "pooled_all"):
        p = ev[name]
        print(f"  {name} (base rate {p['base_rate']:.3%}):")
        for m, r in p["methods"].items():
            print(f"    {m:16s} {r['tp']:5d}/{r['flagged']:<6d} precision {r['precision']:.2%} "
                  f"[{r['precision_ci'][0]:.2%}, {r['precision_ci'][1]:.2%}] lift {r['lift']:.2f}x "
                  f"recall {r['recall']:.2%}")

    out = {
        "protocol": "data/cases/blind_triage_v2_protocol.md",
        "source_parquet": Path(args.parquet).name,
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "params": {"k": K, "deg_min": DEG_MIN, "deg_max": DEG_MAX, "dwell_max_sec": DWELL_MAX,
                   "supernode_cap": SUPERNODE_CAP, "window_hours": WINDOW_HOURS,
                   "primary_min_edges": PRIMARY_MIN_EDGES},
        "frozen_lists_sha256": digest,
        **ev,
        "v2_top_by_window": {f["window_start"]: f["v2_top"] for f in frozen},
    }
    Path(args.out).write_text(json.dumps(out, indent=1, default=float) + "\n", encoding="utf-8")
    print(f"DONE -> {args.out}")


if __name__ == "__main__":
    main()
