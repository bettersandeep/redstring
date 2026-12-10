#!/usr/bin/env python3
"""
RedString Reactive Seed-to-Ring Recovery Benchmark (full 14-day IBM HI-Small Parquet, DuckDB).

Question: an analyst gets one confirmed laundering account (a complaint or alert). If they
expand 2 hops from it, how many accounts must they review, and how much of the ring do they find?

Setup (all set-based SQL over every row of the Parquet, no sampling of edges):
  - Edges: every non-self-transfer with Amount Paid > 0.
  - Laundering accounts L: accounts on either end of any `Is Laundering = 1` edge.
  - Base rate: |L| / |all accounts| over the full 14 days.
  - Seeds: N laundering senders, chosen by md5(account) order (deterministic, label used only to pick seeds).
  - Ground truth ring GT(seed): accounts reachable from the seed by <= 2 outgoing laundering edges.
  - Expansion never reads labels. Methods (seed is always expanded; neighborhood excludes the seed):
      unfiltered      2 hops outgoing, any time, no supernode cap
      temporal_only   hop-2 edge ts >= earliest hop-1 arrival ts at the middle account
      cap_only        middle accounts with degree > cap are kept but not expanded
      redstring       temporal + cap
      random_budget   random accounts from the unfiltered neighborhood, same count as redstring
Metrics: mean accounts to review, recall of GT, precision (share of reviewed accounts in L), lift = precision / base rate.
"""

import argparse
import json
import time
from pathlib import Path

import duckdb

METHODS = {  # name: (temporal, cap)
    "unfiltered": (False, False),
    "temporal_only": (True, False),
    "cap_only": (False, True),
    "redstring": (True, True),
}


def neighborhood_sql(temporal: bool, cap: bool, max_degree: int) -> str:
    return f"""
        WITH h1 AS (
            SELECT s.seed, e.dst AS mid, min(e.ts) AS mts FROM seeds s JOIN e ON e.src = s.seed GROUP BY 1, 2
        ), h2 AS (
            SELECT h1.seed, e.dst AS acc FROM h1 JOIN deg d ON d.acc = h1.mid JOIN e ON e.src = h1.mid
            WHERE {"d.degree <= " + str(max_degree) if cap else "TRUE"}
              AND {"e.ts >= h1.mts" if temporal else "TRUE"}
        )
        SELECT DISTINCT seed, acc FROM (SELECT seed, mid AS acc FROM h1 UNION ALL SELECT seed, acc FROM h2)
        WHERE acc <> seed
    """


def score(con, table: str, base_rate: float) -> dict:
    r = con.execute(f"""
        WITH per AS (
            SELECT s.seed,
                   count(n.acc) AS size,
                   count(n.acc) FILTER (WHERE n.acc IN (SELECT acc FROM lacc)) AS l_hits,
                   (SELECT count(*) FROM gt g WHERE g.seed = s.seed) AS gt_n,
                   count(n.acc) FILTER (WHERE (s.seed, n.acc) IN (SELECT (seed, acc) FROM gt)) AS gt_hits
            FROM seeds s LEFT JOIN {table} n ON n.seed = s.seed GROUP BY s.seed
        )
        SELECT avg(size), median(size), max(size),
               avg(gt_hits / gt_n) FILTER (WHERE gt_n > 0),
               sum(gt_hits) / sum(gt_n),
               avg(l_hits / size) FILTER (WHERE size > 0),
               sum(l_hits) / nullif(sum(size), 0),
               count(*) FILTER (WHERE gt_n > 0 AND gt_hits = gt_n)
        FROM per
    """).fetchone()
    mean_sz, med_sz, max_sz, rec_macro, rec_pooled, prec_macro, prec_pooled, full_rec = r
    return {
        "mean_accounts_to_review": round(mean_sz, 1),
        "median_accounts_to_review": float(med_sz),
        "max_accounts_to_review": int(max_sz),
        "recall_mean": round(rec_macro, 4),
        "recall_pooled": round(rec_pooled, 4),
        "precision_mean": round(prec_macro, 4),
        "precision_pooled": round(prec_pooled, 4),
        "lift_mean": round(prec_macro / base_rate, 2),
        "lift_pooled": round(prec_pooled / base_rate, 2),
        "seeds_with_full_ring_recovered": int(full_rec),
    }


def main():
    p = argparse.ArgumentParser(description="Reactive Seed-to-Ring Recovery Benchmark")
    p.add_argument("--parquet", default="data/raw/ibm_hi_small_0.parquet")
    p.add_argument("--n-seeds", type=int, default=150)
    p.add_argument("--max-degree", type=int, default=200)
    p.add_argument("--out-md", default="data/cases/reactive_benchmark.md")
    p.add_argument("--out-json", default="data/cases/reactive_benchmark.json")
    args = p.parse_args()

    t0 = time.time()
    con = duckdb.connect(":memory:")
    con.execute(f"""
        CREATE TABLE e AS
        SELECT "Account" AS src, "Account.1" AS dst,
               epoch(strptime("Timestamp", '%Y/%m/%d %H:%M'))::BIGINT AS ts, "Is Laundering" AS lab
        FROM read_parquet('{args.parquet}')
        WHERE "Account" <> "Account.1" AND "Amount Paid" > 0
    """)
    rows_total = con.execute(f"SELECT count(*) FROM read_parquet('{args.parquet}')").fetchone()[0]
    span = con.execute("SELECT min(ts), max(ts) FROM e").fetchone()
    con.execute("""CREATE TABLE deg AS SELECT acc, count(DISTINCT nb) AS degree
                   FROM (SELECT src AS acc, dst AS nb FROM e UNION ALL SELECT dst, src FROM e) GROUP BY acc""")
    con.execute("CREATE TABLE lacc AS SELECT src AS acc FROM e WHERE lab = 1 UNION SELECT dst FROM e WHERE lab = 1")
    n_acc = con.execute("SELECT count(*) FROM deg").fetchone()[0]
    n_l = con.execute("SELECT count(*) FROM lacc").fetchone()[0]
    n_edges, n_l_edges = con.execute("SELECT count(*), sum(lab) FROM e").fetchone()
    n_hubs = con.execute(f"SELECT count(*) FROM deg WHERE degree > {args.max_degree}").fetchone()[0]
    base_rate = n_l / n_acc

    con.execute(f"""CREATE TABLE seeds AS SELECT DISTINCT src AS seed FROM e WHERE lab = 1
                    ORDER BY md5(seed) LIMIT {args.n_seeds}""")
    con.execute("""
        CREATE TABLE gt AS
        WITH le AS (SELECT DISTINCT src, dst FROM e WHERE lab = 1),
        g1 AS (SELECT s.seed, le.dst AS acc FROM seeds s JOIN le ON le.src = s.seed)
        SELECT DISTINCT seed, acc FROM (
            SELECT * FROM g1 UNION ALL SELECT g1.seed, le.dst FROM g1 JOIN le ON le.src = g1.acc
        ) WHERE acc <> seed
    """)
    gt_sizes = con.execute("""SELECT avg(c), median(c), count(*) FROM
                              (SELECT s.seed, count(g.acc) c FROM seeds s LEFT JOIN gt g USING (seed) GROUP BY 1)""").fetchone()

    results = {}
    for name, (temporal, cap) in METHODS.items():
        con.execute(f"CREATE TABLE n_{name} AS {neighborhood_sql(temporal, cap, args.max_degree)}")
        results[name] = score(con, f"n_{name}", base_rate)
    # Random baseline: same per-seed review budget as redstring, drawn from the unfiltered neighborhood.
    con.execute("""
        CREATE TABLE n_random_budget AS
        WITH k AS (SELECT seed, count(*) AS k FROM n_redstring GROUP BY seed),
        ranked AS (SELECT u.seed, u.acc, row_number() OVER (PARTITION BY u.seed ORDER BY md5(u.seed || ':' || u.acc)) AS rn
                   FROM n_unfiltered u)
        SELECT r.seed, r.acc FROM ranked r JOIN k USING (seed) WHERE r.rn <= k.k
    """)
    results["random_budget"] = score(con, "n_random_budget", base_rate)
    runtime_s = round(time.time() - t0, 1)

    summary = {
        "dataset": Path(args.parquet).name,
        "parquet_rows": int(rows_total),
        "edges_used": int(n_edges),
        "laundering_edges": int(n_l_edges),
        "days_covered": round((span[1] - span[0]) / 86400, 1),
        "accounts": int(n_acc),
        "laundering_accounts": int(n_l),
        "account_base_rate": round(base_rate, 5),
        "supernode_degree_cap": args.max_degree,
        "accounts_above_cap": int(n_hubs),
        "n_seeds": int(gt_sizes[2]),
        "ground_truth_ring_size_mean": round(gt_sizes[0], 2),
        "ground_truth_ring_size_median": float(gt_sizes[1]),
        "runtime_s": runtime_s,
        "methods": results,
    }
    Path(args.out_json).parent.mkdir(parents=True, exist_ok=True)
    Path(args.out_json).write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")
    Path(args.out_md).write_text(render_md(summary), encoding="utf-8")
    # The Pipeline tab imports this copy, so its figures always match the last benchmark run.
    Path("web/src/generated/reactive_benchmark.json").write_text(json.dumps(summary, indent=2) + "\n", encoding="utf-8")

    print(f"Scanned {rows_total:,} rows, {n_acc:,} accounts, {n_l:,} laundering (base rate {base_rate:.3%}) in {runtime_s}s")
    print(f"{'method':<15}{'review':>9}{'median':>8}{'recall':>9}{'precision':>11}{'lift':>8}")
    for name, r in results.items():
        print(f"{name:<15}{r['mean_accounts_to_review']:>9}{r['median_accounts_to_review']:>8}"
              f"{r['recall_mean']:>9.1%}{r['precision_mean']:>11.2%}{r['lift_mean']:>7}x")
    print(f"Wrote {args.out_md} and {args.out_json}")


def render_md(s: dict) -> str:
    m = s["methods"]
    rs, un, rb = m["redstring"], m["unfiltered"], m["random_budget"]
    rows = "\n".join(
        f"| `{k}` | {r['mean_accounts_to_review']} | {r['median_accounts_to_review']:g} | {r['max_accounts_to_review']} | "
        f"{r['recall_mean']:.1%} | {r['recall_pooled']:.1%} | {r['precision_mean']:.2%} | {r['lift_mean']}x | {r['lift_pooled']}x | "
        f"{r['seeds_with_full_ring_recovered']}/{s['n_seeds']} |"
        for k, r in m.items()
    )
    shrink = un["mean_accounts_to_review"] / max(rs["mean_accounts_to_review"], 1e-9)
    if m["cap_only"] == un:
        cap_line = (f"- The supernode cap changed no neighborhood in this sample: `cap_only` equals `unfiltered`. "
                    f"Only {s['accounts_above_cap']} accounts in the dataset are above the cap, and no seed reaches one as a middle account. "
                    f"All of the gain here comes from the temporal filter. The cap protects against hub blow-up in larger or denser data; this benchmark does not show that.")
    else:
        cap_line = (f"- The supernode cap alone cuts mean review from {un['mean_accounts_to_review']} to "
                    f"{m['cap_only']['mean_accounts_to_review']} at {m['cap_only']['recall_mean']:.1%} recall.")
    return f"""# Reactive Seed-to-Ring Recovery Benchmark

Dataset: `{s['dataset']}` (IBM AMLworld HI-Small, simulated, labelled).
All {s['parquet_rows']:,} Parquet rows were scanned with DuckDB in {s['runtime_s']}s.
After self-transfers and zero amounts were removed, {s['edges_used']:,} edges remain over {s['days_covered']} days.

## Setup

- Accounts: {s['accounts']:,}. Labelled laundering accounts (either end of a laundering edge): {s['laundering_accounts']:,}.
- Account base rate over the full dataset: **{s['account_base_rate']:.3%}**.
- Note: the 0.183% figure in the README is the base rate for one 24h window. It does not apply to all 14 days, so this benchmark uses the measured full-dataset rate.
- Seeds: {s['n_seeds']} laundering senders, sorted by `md5(account)` (deterministic, no hand-picking).
- Ground truth ring per seed: accounts reachable by at most 2 outgoing laundering edges (mean {s['ground_truth_ring_size_mean']}, median {s['ground_truth_ring_size_median']:g}).
- Expansion never reads labels. Labels are used only to pick seeds and to score.
- Supernode cap: a middle account with more than {s['supernode_degree_cap']} distinct counterparties stays in the case but is not expanded. {s['accounts_above_cap']} accounts in the dataset are above the cap.

## Results (2 hops from each seed)

| Method | Mean review | Median | Max | Recall (mean) | Recall (pooled) | Precision (mean) | Lift (mean) | Lift (pooled) | Full ring found |
|---|---|---|---|---|---|---|---|---|---|
{rows}

- `unfiltered`: 2 hops outgoing, any time, no cap.
- `temporal_only`: the hop-2 edge must be at or after the earliest hop-1 arrival.
- `cap_only`: supernode cap only.
- `redstring`: temporal + supernode cap (what `extract_case.py` does, without the amount-ratio filter).
- `random_budget`: the same number of accounts per seed as `redstring`, drawn at random from the unfiltered neighborhood.

## Reading

- `redstring` reviews {rs['mean_accounts_to_review']} accounts per case on average, against {un['mean_accounts_to_review']} for `unfiltered` ({shrink:.1f}x fewer).
- Recall is {rs['recall_mean']:.1%} for `redstring` and {un['recall_mean']:.1%} for `unfiltered`.
- With the same review budget, `random_budget` recovers {rb['recall_mean']:.1%}. This is the honest measure of what the filters add.
- Precision is {rs['precision_mean']:.2%} ({rs['lift_mean']}x the base rate) for `redstring`, against {un['precision_mean']:.2%} ({un['lift_mean']}x) for `unfiltered`.
{cap_line}
- The neighborhoods are small: the forward graph in this data is sparse (most senders pay 1 to 2 counterparties).

## Limits

- IBM HI-Small is simulated. Ring structure in real bank data can be different.
- The ground truth is directional (outgoing laundering edges only). Upstream ring members are out of scope for forward expansion.
- `unfiltered` keeps every edge, so its recall is 100% by construction. The comparisons that matter are review cost, and `random_budget` at equal cost.
- "Precision (mean)" averages per seed. "Lift (pooled)" divides total laundering hits by total accounts reviewed, so large neighborhoods count more.
- Precision counts any labelled laundering account, not only members of the seed's own ring.
"""


if __name__ == "__main__":
    main()
