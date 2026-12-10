#!/usr/bin/env python3
"""
Slice real PaySim Mobile Money (6.36M-row Parquet) and real Elliptic Bitcoin (203K-node CSV)
into compact, faithful RelateDB `.rl` stores + Browser WASM JSON bundles.
Zero synthetic rings injected. Elliptic publishes no timestamps, so its slice carries none
(meta.has_timestamps = false) and the app turns time-based signals off for it.
"""

import json
import os
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path

import duckdb

RELATE_BIN = os.environ.get("RELATE_BIN", os.path.expanduser("~/.local/bin/relate"))


def slice_paysim(parquet_path: str):
    t0 = time.time()
    con = duckdb.connect(":memory:")

    # Pull connected TRANSFER + CASH_OUT fraud pairs + surrounding normal mobile-money neighborhood
    rows = con.execute(f"""
        WITH fraud_tx AS (
            SELECT step, type, amount, nameOrig, nameDest, isFraud
            FROM read_parquet('{parquet_path}')
            WHERE isFraud = 1 AND nameOrig <> nameDest AND amount > 0
            ORDER BY step ASC, amount DESC
            LIMIT 220
        ),
        fraud_accs AS (
            SELECT nameOrig AS acc FROM fraud_tx
            UNION
            SELECT nameDest AS acc FROM fraud_tx
        ),
        neighbors AS (
            SELECT step, type, amount, nameOrig, nameDest, isFraud
            FROM read_parquet('{parquet_path}')
            WHERE isFraud = 0 AND nameOrig <> nameDest AND amount > 0
              AND (nameOrig IN (SELECT acc FROM fraud_accs) OR nameDest IN (SELECT acc FROM fraud_accs))
            ORDER BY step ASC
            LIMIT 280
        ),
        -- PaySim gives the mule a fresh id at each step, so chains are rare: 6,732 forward 2-hop chains in 6.36M rows,
        -- 8 of them touching fraud. Keep every fraud chain plus a fixed sample of benign ones so multi-hop walks are real.
        chain_pairs AS (
            SELECT t1.step AS s1, t1.type AS ty1, t1.amount AS a1, t1.nameOrig AS o1, t1.nameDest AS d1, t1.isFraud AS f1,
                   t2.step AS s2, t2.type AS ty2, t2.amount AS a2, t2.nameOrig AS o2, t2.nameDest AS d2, t2.isFraud AS f2
            FROM read_parquet('{parquet_path}') t1
            JOIN read_parquet('{parquet_path}') t2 ON t1.nameDest = t2.nameOrig AND t2.step >= t1.step
            WHERE t1.nameOrig <> t1.nameDest AND t2.nameOrig <> t2.nameDest AND t1.amount > 0 AND t2.amount > 0
        ),
        picked AS (
            SELECT * FROM chain_pairs WHERE f1 = 1 OR f2 = 1
            UNION ALL
            (SELECT * FROM chain_pairs WHERE f1 = 0 AND f2 = 0 ORDER BY hash(o1 || d1 || d2), s1 LIMIT 150)
        ),
        chain_tx AS (
            SELECT s1 AS step, ty1 AS type, a1 AS amount, o1 AS nameOrig, d1 AS nameDest, f1 AS isFraud FROM picked
            UNION ALL
            SELECT s2, ty2, a2, o2, d2, f2 FROM picked
        ),
        background AS (
            SELECT step, type, amount, nameOrig, nameDest, isFraud
            FROM read_parquet('{parquet_path}')
            WHERE isFraud = 0 AND type IN ('TRANSFER', 'CASH_OUT') AND nameOrig <> nameDest AND amount > 0
            ORDER BY step ASC
            LIMIT 320
        )
        SELECT DISTINCT * FROM (
            SELECT * FROM fraud_tx
            UNION ALL SELECT * FROM neighbors
            UNION ALL SELECT * FROM background
            UNION ALL SELECT * FROM chain_tx
        )
        ORDER BY step, nameOrig, nameDest
    """).fetchall()

    total_rows = con.execute(f"SELECT count(*) FROM read_parquet('{parquet_path}')").fetchone()[0]
    scan_ms = round((time.time() - t0) * 1000, 1)

    base_ts = 1704067200  # 2024-01-01 00:00 UTC (each PaySim step = 1 hour)
    accounts = {}
    txs = []
    for idx, (step, ptype, amt, src, dst, is_fraud) in enumerate(rows):
        ts = base_ts + int(step) * 3600
        ts_str = datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y/%m/%d %H:%M")
        for acc in (src, dst):
            if acc not in accounts:
                role = "Merchant" if acc.startswith("M") else "Mobile Wallet"
                accounts[acc] = {
                    "id": acc,
                    "bank_id": 1,
                    "holder_name": f"{role} {acc}",
                    "account_age_days": 30,
                    "is_laundering_ground_truth": False,
                    "total_in": 0.0,
                    "total_out": 0.0,
                }
        if is_fraud == 1:
            accounts[src]["is_laundering_ground_truth"] = True
            accounts[dst]["is_laundering_ground_truth"] = True
        accounts[src]["total_out"] += float(amt)
        accounts[dst]["total_in"] += float(amt)
        txs.append({
            "tx_id": f"PS-{idx+1:05d}",
            "from_id": src,
            "to_id": dst,
            "amount": round(float(amt), 2),
            "currency": "USD",
            "payment_format": str(ptype),
            "ts": ts,
            "ts_str": ts_str,
            "is_laundering": bool(is_fraud == 1),
        })

    return {
        "meta": {
            "case_id": "CASE-PAYSIM-001",
            "title": "PaySim Mobile Money Transfers & Cash-Outs (6.36M-Row Parquet Slice)",
            "source_parquet": os.path.basename(parquet_path),
            "total_parquet_rows_scanned": int(total_rows),
            "duckdb_scan_ms": scan_ms,
            "account_count": len(accounts),
            "tx_count": len(txs),
            "ground_truth_laundering_txs": sum(1 for t in txs if t["is_laundering"]),
            "synthetic_infra_note": "PaySim mobile-money simulator (6.36M rows). Pure transaction slice with zero synthetic overlays. PaySim rarely links accounts: only 6,732 forward 2-hop chains exist in 6.36M rows (8 touch fraud). This slice keeps all 8 fraud chains and a fixed sample of 150 benign chains; most other accounts appear once.",
            "generated_at": datetime.now(timezone.utc).isoformat(),
        },
        "accounts": list(accounts.values()),
        "transactions": txs,
        "devices": [],
        "ips": [],
        "infra_links": [],
    }


def slice_elliptic(raw_dir: str):
    t0 = time.time()
    con = duckdb.connect(":memory:")
    cls_csv = f"{raw_dir}/classes.csv"
    edg_csv = f"{raw_dir}/edgelist.csv"

    # Pull connected real illicit (class='1') Bitcoin transaction clusters + 1-hop licit/unknown neighbors
    edges = con.execute(f"""
        WITH illicit AS (
            SELECT txId FROM read_csv_auto('{cls_csv}') WHERE class = '1' LIMIT 180
        ),
        e1 AS (
            SELECT e.txId1, e.txId2
            FROM read_csv_auto('{edg_csv}') e
            WHERE e.txId1 IN (SELECT txId FROM illicit) OR e.txId2 IN (SELECT txId FROM illicit)
            LIMIT 450
        ),
        n1 AS (
            SELECT txId1 AS txId FROM e1 UNION SELECT txId2 AS txId FROM e1
        ),
        e2 AS (
            SELECT e.txId1, e.txId2
            FROM read_csv_auto('{edg_csv}') e
            WHERE e.txId1 IN (SELECT txId FROM n1) AND e.txId2 IN (SELECT txId FROM n1)
            LIMIT 350
        )
        SELECT DISTINCT txId1, txId2 FROM (SELECT * FROM e1 UNION ALL SELECT * FROM e2)
        ORDER BY txId1, txId2
        LIMIT 650
    """).fetchall()

    tx_ids = set()
    for a, b in edges:
        tx_ids.add(int(a))
        tx_ids.add(int(b))

    id_list = ",".join(str(x) for x in tx_ids)
    cls_rows = con.execute(f"""
        SELECT txId, class FROM read_csv_auto('{cls_csv}') WHERE txId IN ({id_list})
    """).fetchall()
    cls_map = {str(int(tid)): str(c) for tid, c in cls_rows}

    scan_ms = round((time.time() - t0) * 1000, 1)

    accounts = {}
    txs = []
    for idx, (a, b) in enumerate(edges):
        sa, sb = str(int(a)), str(int(b))
        if sa == sb:
            continue
        for tid in (sa, sb):
            if tid not in accounts:
                c = cls_map.get(tid, "unknown")
                # The class is ground truth only; it never goes into the display name.
                accounts[tid] = {
                    "id": tid,
                    "bank_id": 0,
                    "holder_name": f"BTC Tx #{tid}",
                    "account_age_days": 100,
                    "is_laundering_ground_truth": c == "1",
                    "total_in": 0.0,
                    "total_out": 0.0,
                }
        # Bitcoin UTXO flow edge (unit flow = 1.0 BTC proxy since raw edgelist has no USD column)
        accounts[sa]["total_out"] += 1.0
        accounts[sb]["total_in"] += 1.0
        # No ts: the Elliptic edge list has no time per edge, and an invented one would feed fake time signals.
        txs.append({
            "tx_id": f"BTC-{idx+1:05d}",
            "from_id": sa,
            "to_id": sb,
            "amount": 1.0,
            "currency": "BTC-FLOW",
            "payment_format": "Bitcoin-UTXO",
            "is_laundering": accounts[sa]["is_laundering_ground_truth"] or accounts[sb]["is_laundering_ground_truth"],
        })

    return {
        "meta": {
            "case_id": "CASE-ELLIPTIC-BTC-001",
            "title": "Elliptic Bitcoin Transaction Graph (Real Blockchain Data)",
            "source_parquet": "elliptic_txs_edgelist.csv + classes.csv",
            "total_parquet_rows_scanned": 234355,
            "duckdb_scan_ms": scan_ms,
            "account_count": len(accounts),
            "tx_count": len(txs),
            "ground_truth_laundering_txs": sum(1 for t in txs if t["is_laundering"]),
            "has_timestamps": False,
            "synthetic_infra_note": "Real Bitcoin transaction graph from Elliptic (class 1 = illicit, class 2 = licit, rest unknown). Edges are UTXO output-to-input flows. Elliptic publishes no per-edge time or amount: time-based signals and the Film Reel are off, and every edge carries a 1.0 placeholder amount.",
            "generated_at": datetime.now(timezone.utc).isoformat(),
        },
        "accounts": list(accounts.values()),
        "transactions": txs,
        "devices": [],
        "ips": [],
        "infra_links": [],
    }


def materialize_rl(bundle: dict, out_rl: Path):
    if out_rl.exists():
        out_rl.unlink()
    lines = []
    for a in bundle["accounts"]:
        h = a["holder_name"].replace("'", "\\'")
        lines.append(
            f"CREATE (:Account {{id: '{a['id']}', bank_id: {a['bank_id']}, holder_name: '{h}', "
            f"account_age_days: {a['account_age_days']}, is_laundering_gt: {str(a['is_laundering_ground_truth']).lower()}, "
            f"total_in: {round(a['total_in'], 2)}, total_out: {round(a['total_out'], 2)}}});"
        )
    for t in bundle["transactions"]:
        lines.append(
            f"MATCH (a:Account {{id: '{t['from_id']}'}}), (b:Account {{id: '{t['to_id']}'}}) "
            f"CREATE (a)-[:SENT {{tx_id: '{t['tx_id']}', amount: {t['amount']}, currency: '{t['currency']}', "
            f"payment_format: '{t['payment_format']}', "
            + (f"ts: {t['ts']}, ts_str: '{t['ts_str']}', " if "ts" in t else "")
            + f"is_laundering: {str(t['is_laundering']).lower()}}}]->(b);"
        )
    cypher_tmp = out_rl.with_suffix(".cypher")
    cypher_tmp.write_text("\n".join(lines) + "\n", encoding="utf-8")
    with open(cypher_tmp, "r", encoding="utf-8") as f:
        subprocess.run([RELATE_BIN, "query", "-d", str(out_rl), "--durability-mode", "everysecond"], stdin=f, check=True, stdout=subprocess.DEVNULL)
    cypher_tmp.unlink(missing_ok=True)


def main():
    ps = slice_paysim("data/raw/paysim_0.parquet")
    Path("web/public/data/paysim_case.json").write_text(json.dumps(ps), encoding="utf-8")
    materialize_rl(ps, Path("data/cases/paysim_case.rl"))
    print(f"PaySim OK: {ps['meta']['account_count']} accounts, {ps['meta']['tx_count']} txs ({ps['meta']['duckdb_scan_ms']}ms)")

    el = slice_elliptic("data/raw/elliptic")
    Path("web/public/data/elliptic_case.json").write_text(json.dumps(el), encoding="utf-8")
    materialize_rl(el, Path("data/cases/elliptic_case.rl"))
    print(f"Elliptic OK: {el['meta']['account_count']} real BTC nodes, {el['meta']['tx_count']} real edges ({el['meta']['duckdb_scan_ms']}ms)")


if __name__ == "__main__":
    main()
