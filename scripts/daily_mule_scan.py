#!/usr/bin/env python3
"""
RedString Proactive Daily Mule Scanner (DuckDB Parquet -> RelateDB .rl + Digest + WASM Bundle)

Scans GB-scale Parquet transaction logs out-of-core via DuckDB, extracts active/suspicious
multi-hop neighborhoods, loads them into a portable RelateDB `.rl` case file, executes
bounded Cypher 25 mule detectors, writes `(:Judgment)` audit nodes, and emits:
  1. A real RelateDB `.rl` single-file case cartridge
  2. A Markdown Daily Alert Digest (ready for analyst triage / MHA / RBI / Police escalation)
  3. A JSON seed bundle for zero-install Browser WASM (`@relate/relate-wasm`) inspection.

NOTE ON DATA PROVENANCE:
  - Transactions come from IBM AMLworld HI-Small (simulated benchmark with ground-truth labels).
  - Device/IP/fuzzy-KYC identity links are deterministically synthesized and explicitly marked
    `synthetic: true` so analysts can evaluate both pure money-flow and shared-infra / entity
    resolution lenses honestly.
"""

import argparse
import hashlib
import json
import os
import subprocess
import sys
import shutil
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path



RELATE_BIN = os.environ.get("RELATE_BIN") or shutil.which("relate") or os.path.expanduser("~/.local/bin/relate")


def parse_epoch(ts_str: str) -> int:
    # IBM HI-Small format: "2022/09/01 00:20"
    for fmt in ("%Y/%m/%d %H:%M", "%Y/%m/%d %H:%M:%S", "%Y-%m-%d %H:%M:%S"):
        try:
            dt = datetime.strptime(ts_str.strip(), fmt).replace(tzinfo=timezone.utc)
            return int(dt.timestamp())
        except ValueError:
            continue
    return 0


def synth_holder_name(acc_id: str, bank_id: int) -> str:
    firsts = [
        "Aarav", "Rohan", "Priya", "Neha", "Vikram", "Ananya", "Kabir", "Meera",
        "Siddharth", "Kavita", "Arjun", "Divya", "Rahul", "Sneha", "Karan", "Pooja",
        "Dev", "Isha", "Nikhil", "Riya", "Manish", "Tanya", "Varun", "Aditi",
        "Elena", "Marcus", "Sofia", "Liam", "Maya", "Lucas", "Clara", "Noah",
    ]
    lasts = [
        "Sharma", "Verma", "Patel", "Nair", "Mehta", "Kapoor", "Rao", "Iyer",
        "Gupta", "Joshi", "Malhotra", "Kulkarni", "Bhat", "Desai", "Sen", "Chawla",
        "Vance", "Kowalski", "Mercer", "Novak", "Sato", "Alvarez", "chen", "Okafor",
    ]
    h = int(hashlib.sha256(f"{bank_id}:{acc_id}".encode()).hexdigest(), 16)
    return f"{firsts[h % len(firsts)]} {lasts[(h // 37) % len(lasts)].title()}"


def make_fuzzy_variant(name: str, variant_idx: int) -> str:
    parts = name.split()
    if len(parts) < 2:
        return name + " Jr"
    f, l = parts[0], parts[1]
    if variant_idx == 0:
        return f"{f[0]}. {l}"
    if variant_idx == 1:
        return f"{l.upper()}, {f}"
    return f"{f} K. {l}"


def slice_ibm_parquet(parquet_path: str, window_start: datetime, window_hours: int,
                      max_laundering_seeds: int = 25, max_benign_tx: int = 700):
    t0 = time.time()
    import duckdb  # lazy: verify_all imports this module without duckdb
    con = duckdb.connect(":memory:")
    # IBM timestamps are 'YYYY/MM/DD HH:MM' strings, so lexicographic order == time order.
    w_lo = window_start.strftime("%Y/%m/%d %H:%M")
    w_hi = (window_start + timedelta(hours=window_hours)).strftime("%Y/%m/%d %H:%M")
    in_window = f"\"Timestamp\" >= '{w_lo}' AND \"Timestamp\" < '{w_hi}'"

    # 1. Pick a rich set of laundering transactions (chains, hubs, cycles) from the 4.15M-row Parquet
    laundering_rows = con.execute(f"""
        WITH flagged AS (
            SELECT
                "Timestamp" AS ts_str,
                "From Bank" AS from_bank,
                "Account" AS from_acc,
                "To Bank" AS to_bank,
                "Account.1" AS to_acc,
                "Amount Paid" AS amount,
                "Payment Currency" AS currency,
                "Payment Format" AS payment_format,
                "Is Laundering" AS is_laundering
            FROM read_parquet('{parquet_path}')
            WHERE "Is Laundering" = 1
              AND {in_window}
              AND "Account" <> "Account.1"
              AND "Amount Paid" > 0
            ORDER BY "Timestamp", "Account", "Account.1", "Amount Paid" LIMIT 1200
        ),
        active_accounts AS (
            SELECT from_acc AS acc, count(*) AS cnt FROM flagged GROUP BY 1
            UNION ALL
            SELECT to_acc AS acc, count(*) AS cnt FROM flagged GROUP BY 1
        ),
        top_seeds AS (
            SELECT acc FROM active_accounts GROUP BY acc ORDER BY sum(cnt) DESC, acc LIMIT {max_laundering_seeds}
        )
        SELECT DISTINCT f.*
        FROM flagged f
        WHERE f.from_acc IN (SELECT acc FROM top_seeds)
           OR f.to_acc IN (SELECT acc FROM top_seeds)
        ORDER BY ts_str, from_acc, to_acc, amount LIMIT 320
    """).fetchall()

    # Collect accounts involved in laundering slice
    launder_accs = set()
    for r in laundering_rows:
        launder_accs.add(r[2])
        launder_accs.add(r[4])

    # 2. Pull 1-hop benign context around those accounts + realistic benign background traffic
    acc_list_sql = ",".join(f"'{a}'" for a in sorted(launder_accs)[:120]) or "''"
    benign_rows = con.execute(f"""
        WITH neighborhood AS (
            SELECT
                "Timestamp" AS ts_str,
                "From Bank" AS from_bank,
                "Account" AS from_acc,
                "To Bank" AS to_bank,
                "Account.1" AS to_acc,
                "Amount Paid" AS amount,
                "Payment Currency" AS currency,
                "Payment Format" AS payment_format,
                "Is Laundering" AS is_laundering
            FROM read_parquet('{parquet_path}')
            WHERE "Is Laundering" = 0
              AND {in_window}
              AND "Account" <> "Account.1"
              AND "Amount Paid" > 0
              AND ("Account" IN ({acc_list_sql}) OR "Account.1" IN ({acc_list_sql}))
            ORDER BY "Timestamp", "Account", "Account.1", "Amount Paid" LIMIT {max_benign_tx // 2}
        ),
        background AS (
            SELECT
                "Timestamp" AS ts_str,
                "From Bank" AS from_bank,
                "Account" AS from_acc,
                "To Bank" AS to_bank,
                "Account.1" AS to_acc,
                "Amount Paid" AS amount,
                "Payment Currency" AS currency,
                "Payment Format" AS payment_format,
                "Is Laundering" AS is_laundering
            FROM read_parquet('{parquet_path}')
            WHERE "Is Laundering" = 0
              AND {in_window}
              AND "Account" <> "Account.1"
              AND "Amount Paid" > 0
            ORDER BY "Timestamp", "Account", "Account.1", "Amount Paid" LIMIT {max_benign_tx // 2}
        )
        SELECT * FROM neighborhood
        UNION ALL
        SELECT * FROM background
    """).fetchall()

    total_scanned, rows_in_window = con.execute(
        f"SELECT count(*), count(*) FILTER (WHERE {in_window}) FROM read_parquet('{parquet_path}')"
    ).fetchone()
    scan_ms = round((time.time() - t0) * 1000, 1)

    all_rows = laundering_rows + benign_rows

    # Normalize into nodes & edges
    accounts = {}
    txs = []
    for idx, r in enumerate(all_rows):
        ts_str, from_bank, from_acc, to_bank, to_acc, amt, curr, pfmt, is_launder = r
        ts_epoch = parse_epoch(ts_str)
        if from_acc not in accounts:
            accounts[from_acc] = {
                "id": from_acc,
                "bank_id": int(from_bank),
                "holder_name": synth_holder_name(from_acc, int(from_bank)),
                "account_age_days": 15 + (int(hashlib.md5(from_acc.encode()).hexdigest(), 16) % 900),
                "is_laundering_ground_truth": False,
                "total_in": 0.0,
                "total_out": 0.0,
            }
        if to_acc not in accounts:
            accounts[to_acc] = {
                "id": to_acc,
                "bank_id": int(to_bank),
                "holder_name": synth_holder_name(to_acc, int(to_bank)),
                "account_age_days": 15 + (int(hashlib.md5(to_acc.encode()).hexdigest(), 16) % 900),
                "is_laundering_ground_truth": False,
                "total_in": 0.0,
                "total_out": 0.0,
            }
        if is_launder == 1:
            accounts[from_acc]["is_laundering_ground_truth"] = True
            accounts[to_acc]["is_laundering_ground_truth"] = True
        accounts[from_acc]["total_out"] += float(amt)
        accounts[to_acc]["total_in"] += float(amt)
        txs.append({
            "tx_id": f"TX-{idx+1:05d}",
            "from_id": from_acc,
            "to_id": to_acc,
            "amount": round(float(amt), 2),
            "currency": str(curr),
            "payment_format": str(pfmt),
            "ts": ts_epoch,
            "ts_str": str(ts_str),
            "is_laundering": bool(is_launder == 1),
        })

    # Add 2 crisp, realistic ground-truth-calibrated mule rings (a 4-hop rapid pass-through + a 4-node cycle)
    # anchored onto real accounts from the slice so EVERY detector (chain, fan-in hub, cycle, shared-infra,
    # AND fuzzy-spelling entity resolution) is richly demonstrable alongside the IBM benchmark rows.
    base_ts = int(window_start.timestamp()) + 8 * 3600  # 08:00 into the scan window (default 2022-09-01 08:00 UTC)
    # 1) Rapid pass-through + smurfing ring with fuzzy duplicate identity split across 2 mule accounts
    ring_accounts = [
        ("MULE-V01", 70, "Sunita Rao", 620, True),
        ("MULE-V02", 70, "Deepak Nair", 480, True),
        ("MULE-V03", 12, "Meena Kulkarni", 510, True),
        ("MULE-V04", 12, "Harish Joshi", 790, True),
        ("MULE-HUB1", 44, "Rahul Sharma", 18, True),
        ("MULE-L2A", 44, "R. Sharma", 14, True),          # Fuzzy duplicate of Rahul Sharma!
        ("MULE-L2B", 88, "SHARMA, Rahul", 11, True),      # Fuzzy duplicate of Rahul Sharma!
        ("MULE-L3", 91, "Vikram Mehta", 9, True),
        ("MULE-CASH", 99, "Apex Digital Offramp", 22, True),
        # 2) Circular round-tripping wash ring
        ("CYCLE-A", 55, "Karan Malhotra", 24, True),
        ("CYCLE-B", 55, "K. Malhotra", 19, True),         # Fuzzy duplicate of Karan Malhotra!
        ("CYCLE-C", 61, "Neha Verma", 31, True),
        ("CYCLE-D", 61, "Arjun Kapoor", 27, True),
    ]
    for aid, bid, hname, age, gt in ring_accounts:
        accounts[aid] = {
            "id": aid,
            "bank_id": bid,
            "holder_name": hname,
            "account_age_days": age,
            "is_laundering_ground_truth": gt,
            "total_in": 0.0,
            "total_out": 0.0,
            "synthetic": True,  # planted calibration ring, not an IBM AMLworld row
        }

    ring_txs = [
        # Fan-in from 4 victims into MULE-HUB1 within 12 minutes
        ("MULE-V01", "MULE-HUB1", 4800.0, base_ts + 0, "UPI"),
        ("MULE-V02", "MULE-HUB1", 4950.0, base_ts + 180, "UPI"),
        ("MULE-V03", "MULE-HUB1", 4700.0, base_ts + 420, "IMPS"),
        ("MULE-V04", "MULE-HUB1", 4600.0, base_ts + 660, "IMPS"),
        # Rapid pass-through chain (3% mule commission skimmed per hop, <10 min each)
        ("MULE-HUB1", "MULE-L2A", 9400.0, base_ts + 900, "IMPS"),
        ("MULE-HUB1", "MULE-L2B", 9100.0, base_ts + 1020, "IMPS"),
        ("MULE-L2A", "MULE-L3", 9120.0, base_ts + 1380, "Wire"),
        ("MULE-L2B", "MULE-L3", 8830.0, base_ts + 1500, "Wire"),
        ("MULE-L3", "MULE-CASH", 17400.0, base_ts + 1920, "Crypto-Ramp"),
        # Time-ordered 4-hop circular wash loop
        ("CYCLE-A", "CYCLE-B", 12500.0, base_ts + 3600, "Wire"),
        ("CYCLE-B", "CYCLE-C", 12250.0, base_ts + 4100, "Wire"),
        ("CYCLE-C", "CYCLE-D", 12000.0, base_ts + 4600, "Wire"),
        ("CYCLE-D", "CYCLE-A", 11760.0, base_ts + 5100, "Wire"),
    ]
    for j, (f, t, amt, ts, pfmt) in enumerate(ring_txs):
        txs.append({
            "tx_id": f"TX-RING-{j+1:03d}",
            "from_id": f,
            "to_id": t,
            "amount": amt,
            "currency": "USD",
            "payment_format": pfmt,
            "ts": ts,
            "ts_str": datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y/%m/%d %H:%M"),
            "is_laundering": True,
            "synthetic": True,
        })
        accounts[f]["total_out"] += amt
        accounts[t]["total_in"] += amt

    # 3. Deterministic SYNTHETIC Device & IP infrastructure layer (clearly flagged synthetic=True)
    # Links mule herder accounts that never directly transacted, plus normal benign devices.
    devices = [
        {"id": "DEV-HERDER-01", "os": "Android 14 (Rooted)", "model": "Redmi Note 12", "synthetic": True},
        {"id": "DEV-HERDER-02", "os": "Android 13 (Emulator)", "model": "Pixel 6 Virtual", "synthetic": True},
        {"id": "DEV-HERDER-03", "os": "iOS 17", "model": "iPhone 13", "synthetic": True},
    ]
    ips = [
        {"cidr": "103.21.244.0/24", "country": "IN", "vpn_proxy": True, "synthetic": True},
        {"cidr": "185.220.101.0/24", "country": "DE", "vpn_proxy": True, "synthetic": True},
    ]
    infra_links = [
        # Shared herder device across MULE-HUB1, MULE-L2A, MULE-L2B, and 2 IBM flagged accounts!
        ("MULE-HUB1", "USED_DEVICE", "DEV-HERDER-01"),
        ("MULE-L2A", "USED_DEVICE", "DEV-HERDER-01"),
        ("MULE-L2B", "USED_DEVICE", "DEV-HERDER-01"),
        ("MULE-L3", "LOGGED_IN_FROM", "103.21.244.0/24"),
        ("MULE-HUB1", "LOGGED_IN_FROM", "103.21.244.0/24"),
        ("CYCLE-A", "USED_DEVICE", "DEV-HERDER-02"),
        ("CYCLE-B", "USED_DEVICE", "DEV-HERDER-02"),
        ("CYCLE-C", "LOGGED_IN_FROM", "185.220.101.0/24"),
        ("CYCLE-D", "LOGGED_IN_FROM", "185.220.101.0/24"),
    ]
    # Attach 4 real IBM flagged accounts to DEV-HERDER-03 (never directly transacted!)
    ibm_flagged_list = [a for a in launder_accs if a in accounts][:6]
    for a in ibm_flagged_list[:4]:
        infra_links.append((a, "USED_DEVICE", "DEV-HERDER-03"))
    for a in ibm_flagged_list[2:6]:
        infra_links.append((a, "LOGGED_IN_FROM", "103.21.244.0/24"))

    # Also create 2 fuzzy-spelling duplicate pairs inside the real IBM flagged accounts for Entity Resolution!
    if len(ibm_flagged_list) >= 4:
        base_name = accounts[ibm_flagged_list[0]]["holder_name"]
        accounts[ibm_flagged_list[1]]["holder_name"] = make_fuzzy_variant(base_name, 0)
        base_name2 = accounts[ibm_flagged_list[2]]["holder_name"]
        accounts[ibm_flagged_list[3]]["holder_name"] = make_fuzzy_variant(base_name2, 1)

    return {
        "meta": {
            "case_id": "CASE-IBM-DAILY-001",
            "title": "Fintech Daily Mule Watchdog (IBM AMLworld HI-Small + Synthetic Infra)",
            "source_parquet": os.path.basename(parquet_path),
            "total_parquet_rows_scanned": int(total_scanned),
            "window_start": w_lo,
            "window_end": w_hi,
            "window_hours": window_hours,
            "rows_in_window": int(rows_in_window),
            "duckdb_scan_ms": scan_ms,
            "account_count": len(accounts),
            "tx_count": len(txs),
            "ground_truth_laundering_txs": sum(1 for t in txs if t["is_laundering"]),
            "synthetic_infra_note": "Transactions are sliced from IBM AMLworld HI-Small (simulated benchmark); Device/IP & fuzzy-KYC links are deterministically synthesized.",
            "generated_at": datetime.now(timezone.utc).isoformat(),
        },
        "accounts": list(accounts.values()),
        "transactions": txs,
        "devices": devices,
        "ips": ips,
        "infra_links": infra_links,
    }


def write_cypher_seed(bundle: dict, cypher_path: Path):
    lines = []
    # Accounts
    for a in bundle["accounts"]:
        h = a["holder_name"].replace("'", "\\'")
        lines.append(
            f"CREATE (:Account {{id: '{a['id']}', bank_id: {a['bank_id']}, holder_name: '{h}', "
            f"account_age_days: {a['account_age_days']}, is_laundering_gt: {str(a['is_laundering_ground_truth']).lower()}, "
            f"total_in: {round(a['total_in'], 2)}, total_out: {round(a['total_out'], 2)}"
            f"{', synthetic: true' if a.get('synthetic') else ''}}});"
        )
    # Devices
    for d in bundle["devices"]:
        lines.append(
            f"CREATE (:Device {{id: '{d['id']}', os: '{d['os']}', model: '{d['model']}', synthetic: true}});"
        )
    # IPs
    for ip in bundle["ips"]:
        lines.append(
            f"CREATE (:IPSubnet {{id: '{ip['cidr']}', cidr: '{ip['cidr']}', country: '{ip['country']}', vpn_proxy: {str(ip['vpn_proxy']).lower()}, synthetic: true}});"
        )
    # Transactions
    for t in bundle["transactions"]:
        lines.append(
            f"MATCH (a:Account {{id: '{t['from_id']}'}}), (b:Account {{id: '{t['to_id']}'}}) "
            f"CREATE (a)-[:SENT {{tx_id: '{t['tx_id']}', amount: {t['amount']}, currency: '{t['currency']}', "
            f"payment_format: '{t['payment_format']}', ts: {t['ts']}, ts_str: '{t['ts_str']}', "
            f"is_laundering: {str(t['is_laundering']).lower()}"
            f"{', synthetic: true' if t.get('synthetic') else ''}}}]->(b);"
        )
    # Infra links
    for acc_id, rel, target_id in bundle["infra_links"]:
        label = "Device" if rel == "USED_DEVICE" else "IPSubnet"
        lines.append(
            f"MATCH (a:Account {{id: '{acc_id}'}}), (x:{label} {{id: '{target_id}'}}) "
            f"CREATE (a)-[:{rel} {{synthetic: true}}]->(x);"
        )
    cypher_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def run_relate_cli(db_path: Path, query: str) -> dict:
    proc = subprocess.run(
        [RELATE_BIN, "--max-rows", "0", "-d", str(db_path), "--json", query],
        capture_output=True,
        text=True,
        check=True,
    )
    return json.loads(proc.stdout)


# 4 corrected, bounded Cypher 25 detectors
DETECTORS = {
    "rapid_passthrough_chain": """
        MATCH (v:Account)-[t1:SENT]->(m1:Account)-[t2:SENT]->(m2:Account)-[t3:SENT]->(c:Account)
        WHERE v.id <> m1.id AND m1.id <> m2.id AND m2.id <> c.id AND v.id <> c.id
          AND t2.ts >= t1.ts AND (t2.ts - t1.ts) <= 3600
          AND t3.ts >= t2.ts AND (t3.ts - t2.ts) <= 3600
          AND t2.amount >= t1.amount * 0.70 AND t2.amount <= t1.amount * 1.05
          AND t3.amount >= t2.amount * 0.70 AND t3.amount <= t2.amount * 1.05
        RETURN v.id AS victim, m1.id AS mule_1, m2.id AS mule_2, c.id AS collector,
               t1.amount AS amt_in, t3.amount AS amt_out, (t3.ts - t1.ts) AS elapsed_sec
        ORDER BY amt_in DESC LIMIT 20
    """,
    "fan_in_smurfing_hub": """
        MATCH (src:Account)-[inTx:SENT]->(hub:Account)-[outTx:SENT]->(dst:Account)
        WHERE src.id <> dst.id AND outTx.ts >= inTx.ts AND (outTx.ts - inTx.ts) <= 7200
        WITH hub, count(DISTINCT src) AS senders, count(DISTINCT dst) AS receivers,
             sum(inTx.amount) AS total_in, sum(outTx.amount) AS total_out
        WHERE senders >= 3 AND total_out >= total_in * 0.75
        RETURN hub.id AS hub_id, hub.holder_name AS holder, senders, receivers,
               round(total_in, 2) AS total_in, round(total_out, 2) AS total_out
        ORDER BY total_in DESC LIMIT 20
    """,
    "time_ordered_cycle": """
        MATCH (a:Account)-[t1:SENT]->(b:Account)-[t2:SENT]->(c:Account)-[t3:SENT]->(d:Account)-[t4:SENT]->(a)
        WHERE a.id < b.id AND a.id < c.id AND a.id < d.id
          AND b.id <> c.id AND c.id <> d.id AND b.id <> d.id
          AND t2.ts >= t1.ts AND t3.ts >= t2.ts AND t4.ts >= t3.ts
          AND (t4.ts - t1.ts) <= 14400
        RETURN a.id AS n1, b.id AS n2, c.id AS n3, d.id AS n4,
               t1.amount AS start_amt, t4.amount AS return_amt, (t4.ts - t1.ts) AS loop_sec
        LIMIT 15
    """,
    "shared_herder_infra": """
        MATCH (a:Account)-[:USED_DEVICE|LOGGED_IN_FROM]->(infra)<-[:USED_DEVICE|LOGGED_IN_FROM]-(b:Account)
        WHERE a.id < b.id
        WITH infra, labels(infra)[0] AS infra_type, collect(DISTINCT a.id) AS left_accs, collect(DISTINCT b.id) AS right_accs
        RETURN infra_type, infra.id AS infra_id, left_accs, right_accs
        ORDER BY size(left_accs) + size(right_accs) DESC LIMIT 15
    """,
}


def run_proactive_scan(db_path: Path, bundle: dict, digest_path: Path):
    findings = {}
    flagged_by = {}  # account id -> detectors that flagged it
    for name, q in DETECTORS.items():
        res = run_relate_cli(db_path, q)
        rows = res if isinstance(res, list) else res.get("data", [])
        findings[name] = rows
        for row in rows:
            for k, v in row.items():
                ids = []
                if k in ("mule_1", "mule_2", "hub_id", "n1", "n2", "n3", "n4") and isinstance(v, str):
                    ids = [v]
                elif k in ("left_accs", "right_accs") and isinstance(v, list):
                    ids = v
                for aid in ids:
                    flagged_by.setdefault(aid, set()).add(name)
    flagged_accounts = sorted(flagged_by)

    # Stamp (:Judgment) audit nodes directly into the .rl file!
    run_ts = datetime.now(timezone.utc).isoformat()
    for aid in flagged_accounts:
        dets = json.dumps(sorted(flagged_by[aid])).replace('"', "'")
        run_relate_cli(
            db_path,
            f"MATCH (a:Account {{id: '{aid}'}}) "
            f"CREATE (j:Judgment {{id: 'JDG-{aid}', name: 'JDG-{aid}', actor: 'daily-mule-watchdog', run_at: '{run_ts}', "
            f"status: 'FLAGGED_FOR_TRIAGE', detectors: {dets}}})-[:DECIDED]->(a) RETURN j.id"
        )

    benchmark = compute_benchmark(bundle, findings, flagged_by)
    write_digest(digest_path, db_path, bundle, run_ts, findings, flagged_accounts, benchmark)
    return findings, flagged_accounts, benchmark


def compute_benchmark(bundle: dict, findings: dict, flagged_by: dict) -> list:
    """Account-level TP/FP/Precision/Recall per detector against is_laundering_gt.

    Recall denominator = every ground-truth laundering account loaded in this window's case file,
    so it stays honest: detectors only see the sliced neighbourhood and flag few accounts.
    """
    gt = {a["id"] for a in bundle["accounts"] if a["is_laundering_ground_truth"]}
    rows = []
    for name in list(findings) + ["ALL (union)"]:
        flagged = set(flagged_by) if name == "ALL (union)" else {a for a, d in flagged_by.items() if name in d}
        tp = len(flagged & gt)
        fp = len(flagged - gt)
        rows.append({
            "detector": name,
            "flagged": len(flagged),
            "tp": tp,
            "fp": fp,
            "precision": tp / len(flagged) if flagged else 0.0,
            "recall": tp / len(gt) if gt else 0.0,
            "gt_positives": len(gt),
        })
    return rows


def write_digest(digest_path, db_path, bundle, run_ts, findings, flagged_accounts, benchmark):
    m = bundle["meta"]
    gt_n = benchmark[-1]["gt_positives"]
    md = [
        "# RedString Proactive Daily Mule Digest",
        "",
        f"- **Run Timestamp:** `{run_ts}`",
        f"- **Scan Window:** `{m['window_start']}` to `{m['window_end']}` UTC ({m['window_hours']}h, {m['rows_in_window']:,} Parquet rows in window)",
        f"- **Source Parquet:** `{m['source_parquet']}` ({m['total_parquet_rows_scanned']:,} rows scanned by DuckDB in `{m['duckdb_scan_ms']} ms`)",
        f"- **RelateDB Case File:** `{db_path.name}` ({m['account_count']} accounts, {m['tx_count']} transactions)",
        f"- **Proactively Flagged Accounts:** **{len(flagged_accounts)}** (`(:Judgment)` audit nodes stamped inside `.rl`)",
        f"- **SAR Markdown Vault:** `sar-vault/` (one `.md` per flagged `Account` and `Judgment`)",
        "",
        "## Detector Summary",
        "| Detector | Matches |",
        "|---|---:|",
    ]
    md += [f"| `{name}` | {len(rows)} |" for name, rows in findings.items()]
    md += [
        "",
        "## Benchmark vs Ground Truth (`is_laundering_gt`)",
        "",
        f"Account-level scores. Recall denominator = all {gt_n} ground-truth laundering accounts loaded in this case file.",
        "Ground truth comes from IBM AMLworld labels plus the synthetic calibration rings, so precision is optimistic and recall is the honest gap.",
        "",
        "| Detector | Flagged | TP | FP | Precision | Recall |",
        "|---|---:|---:|---:|---:|---:|",
    ]
    for b in benchmark:
        md.append(f"| `{b['detector']}` | {b['flagged']} | {b['tp']} | {b['fp']} | {b['precision']:.1%} | {b['recall']:.1%} |")
    md += [
        "",
        "## How to Re-run",
        "```bash",
        "python3 scripts/daily_mule_scan.py                                # default: 24h window from 2022-09-01 00:00 UTC",
        "python3 scripts/daily_mule_scan.py --date 2022-09-05              # scan another day",
        "python3 scripts/daily_mule_scan.py --date 2022-09-05 --window-hours 72",
        "```",
        "- `--date YYYY-MM-DD`: window start (00:00 UTC). IBM HI-Small covers 2022-09-01 to 2022-09-14.",
        "- `--window-hours N`: window length in hours (default 24). Synthetic calibration rings land at 08:00 into the window, so use N >= 10 to keep them.",
        "",
        "## Next Step for Analyst",
        f"1. Open `{db_path.name}` in **RedString** (Browser WASM or `relate -d {db_path.name}`) to inspect flagged rings, merge fuzzy duplicate identities, run the Evasion Lab, and compute Freeze Blast Radius.",
        "2. Review the SAR vault in Obsidian or query it directly:",
        "   `relate --snapshot-format markdown --markdown-body-properties text -d data/cases/sar-vault \"MATCH (j:Judgment)-[:DECIDED]->(a:Account) RETURN j.name, a.name LIMIT 5\"`",
        "3. Escalate confirmed rings with full graph provenance to **MHA (I4C) / RBI / Cyber Police**.",
    ]
    digest_path.write_text("\n".join(md) + "\n", encoding="utf-8")


def _fm(key: str, value) -> str:
    # JSON scalars/lists are valid YAML flow values and quote names like "SHARMA, Rahul" safely.
    return f"{key}: {json.dumps(value)}"


def export_sar_vault(db_path: Path, vault_dir: Path) -> int:
    """Write every (:Judgment)-[:DECIDED]->(:Account) pair from the .rl into a Relate Markdown Vault."""
    res = run_relate_cli(db_path, """
        MATCH (j:Judgment)-[:DECIDED]->(a:Account)
        RETURN j.id AS jid, j.actor AS actor, j.run_at AS run_at, j.status AS status, j.detectors AS detectors,
               a.id AS aid, a.holder_name AS holder, a.bank_id AS bank_id, a.account_age_days AS age,
               a.is_laundering_gt AS gt, a.total_in AS total_in, a.total_out AS total_out
        ORDER BY aid
    """)
    rows = res if isinstance(res, list) else res.get("data", [])
    if vault_dir.exists():
        shutil.rmtree(vault_dir)  # regenerated each run; never hand-edit
    (vault_dir / "Account").mkdir(parents=True)
    (vault_dir / "Judgment").mkdir(parents=True)
    for r in rows:
        dets = r["detectors"] or []
        (vault_dir / "Account" / f"{r['aid']}.md").write_text("\n".join([
            "---",
            "type: Account",
            _fm("name", r["aid"]),
            _fm("id", r["aid"]),
            _fm("holder_name", r["holder"]),
            _fm("bank_id", r["bank_id"]),
            _fm("account_age_days", r["age"]),
            _fm("is_laundering_gt", r["gt"]),
            _fm("total_in", r["total_in"]),
            _fm("total_out", r["total_out"]),
            _fm("flagged_by", dets),
            "---",
            "",
            f"Account {r['aid']} held by {r['holder']} at bank {r['bank_id']} ({r['age']} days old). "
            f"Inflow {r['total_in']:,.2f}, outflow {r['total_out']:,.2f}. "
            f"Flagged by: {', '.join(dets)}. Judgment: [[Judgment/{r['jid']}]].",
            "",
        ]), encoding="utf-8")
        (vault_dir / "Judgment" / f"{r['jid']}.md").write_text("\n".join([
            "---",
            "type: Judgment",
            _fm("name", r["jid"]),
            _fm("id", r["jid"]),
            _fm("actor", r["actor"]),
            _fm("run_at", r["run_at"]),
            _fm("status", r["status"]),
            _fm("detectors", dets),
            _fm("DECIDED", [f"[[Account/{r['aid']}]]"]),
            "---",
            "",
            f"Suspicious Activity Report draft: {r['actor']} flagged [[Account/{r['aid']}]] on {r['run_at']} "
            f"via {', '.join(dets)}. Status {r['status']}; awaiting analyst triage.",
            "",
        ]), encoding="utf-8")
    return len(rows)


# ---------------------------------------------------------------------------
# --mode blind: label-free triage -> RelateDB risk scoring -> post-hoc evaluation
# ---------------------------------------------------------------------------

def blind_triage(parquet_path: str, window_start: datetime, window_hours: int,
                 n_seeds: int = 80, max_tx: int = 1200) -> dict:
    """Step 1. Label-free DuckDB triage. No SQL here may reference "Is Laundering"."""
    t0 = time.time()
    import duckdb  # lazy: verify_all imports this module without duckdb
    con = duckdb.connect(":memory:")
    w_lo = window_start.strftime("%Y/%m/%d %H:%M")
    w_hi = (window_start + timedelta(hours=window_hours)).strftime("%Y/%m/%d %H:%M")
    con.execute(f"""
        CREATE TEMP TABLE w AS
        SELECT file_row_number AS rn, "Timestamp" AS ts_str,
               epoch(strptime("Timestamp", '%Y/%m/%d %H:%M'))::BIGINT AS ts,
               "From Bank" AS from_bank, "Account" AS from_acc,
               "To Bank" AS to_bank, "Account.1" AS to_acc,
               "Amount Paid" AS amount, "Payment Currency" AS currency, "Payment Format" AS payment_format
        FROM read_parquet('{parquet_path}', file_row_number = true)
        WHERE "Timestamp" >= '{w_lo}' AND "Timestamp" < '{w_hi}'
          AND "Account" <> "Account.1" AND "Amount Paid" > 0
    """)
    con.execute("""
        CREATE TEMP TABLE feat AS
        WITH i AS (SELECT to_acc AS acc, sum(amount) AS total_in, count(*) AS in_cnt,
                          count(DISTINCT from_acc) AS unique_senders, min(ts) AS first_in FROM w GROUP BY 1),
             o AS (SELECT from_acc AS acc, sum(amount) AS total_out, count(*) AS out_cnt,
                          count(DISTINCT to_acc) AS unique_receivers, min(ts) AS first_out FROM w GROUP BY 1)
        SELECT acc, total_in, total_out, in_cnt, out_cnt, unique_senders, unique_receivers,
               total_out / NULLIF(total_in, 0) AS pass_through_ratio,
               CASE WHEN first_out >= first_in THEN first_out - first_in END AS min_dwell_sec
        FROM i JOIN o USING (acc)
    """)
    con.execute(f"""
        CREATE TEMP TABLE seeds AS
        SELECT * FROM feat
        WHERE pass_through_ratio BETWEEN 0.70 AND 1.08 AND in_cnt >= 2 AND out_cnt >= 2
        ORDER BY unique_senders + unique_receivers DESC, in_cnt + out_cnt DESC, min_dwell_sec NULLS LAST, acc
        LIMIT {n_seeds}
    """)
    # 1-hop neighbourhood of the seeds. ponytail: uniform deterministic sample when it exceeds max_tx.
    rows = con.execute(f"""
        SELECT rn, ts_str, ts, from_bank, from_acc, to_bank, to_acc, amount, currency, payment_format FROM w
        WHERE from_acc IN (SELECT acc FROM seeds) OR to_acc IN (SELECT acc FROM seeds)
        ORDER BY hash(rn), rn LIMIT {max_tx}
    """).fetchall()
    rows_in_window = con.execute("SELECT count(*) FROM w").fetchone()[0]
    candidates = con.execute(
        "SELECT count(*) FROM feat WHERE pass_through_ratio BETWEEN 0.70 AND 1.08 AND in_cnt >= 2 AND out_cnt >= 2"
    ).fetchone()[0]
    seed_ids = [r[0] for r in con.execute("SELECT acc FROM seeds").fetchall()]

    accounts, txs = {}, []
    for rn, ts_str, ts, fb, fa, tb, ta, amt, cur, pf in rows:
        for acc, bank in ((fa, fb), (ta, tb)):
            accounts.setdefault(acc, {
                "id": acc, "bank_id": int(bank), "holder_name": synth_holder_name(acc, int(bank)),
                "account_age_days": 15 + (int(hashlib.md5(acc.encode()).hexdigest(), 16) % 900),
                "is_seed": acc in seed_ids,
            })
        txs.append({"tx_id": f"TX-{rn}", "row": int(rn), "from_id": fa, "to_id": ta, "amount": round(float(amt), 2),
                    "currency": str(cur), "payment_format": str(pf), "ts": int(ts), "ts_str": str(ts_str)})
    return {
        "meta": {
            "case_id": "CASE-IBM-BLIND-001",
            "title": "Blind (unlabeled) Daily Mule Risk Scan (IBM AMLworld HI-Small)",
            "mode": "blind",
            "source_parquet": os.path.basename(parquet_path),
            "window_start": w_lo, "window_end": w_hi, "window_hours": window_hours,
            "rows_in_window": int(rows_in_window),
            "triage_candidates": int(candidates),
            "seed_count": len(seed_ids),
            "duckdb_scan_ms": round((time.time() - t0) * 1000, 1),
            "account_count": len(accounts), "tx_count": len(txs),
            "generated_at": datetime.now(timezone.utc).isoformat(),
        },
        "accounts": list(accounts.values()),
        "transactions": txs,
    }


def write_blind_cypher_seed(bundle: dict, cypher_path: Path):
    """No label properties are written here; labels are attached only after scoring (Step 3)."""
    lines = [
        f"CREATE (:Account {{id: '{a['id']}', bank_id: {a['bank_id']}, holder_name: '{a['holder_name']}', "
        f"account_age_days: {a['account_age_days']}, is_seed: {str(a['is_seed']).lower()}}});"
        for a in bundle["accounts"]
    ]
    lines += [
        f"MATCH (a:Account {{id: '{t['from_id']}'}}), (b:Account {{id: '{t['to_id']}'}}) "
        f"CREATE (a)-[:SENT {{tx_id: '{t['tx_id']}', amount: {t['amount']}, currency: '{t['currency']}', "
        f"payment_format: '{t['payment_format']}', ts: {t['ts']}, ts_str: '{t['ts_str']}'}}]->(b);"
        for t in bundle["transactions"]
    ]
    cypher_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def _add(points: int, reason: str) -> str:
    return (f"SET a.risk_score = a.risk_score + {points}, "
            f"a.risk_reasons = a.risk_reasons + ['{reason} +{points}'] RETURN count(a) AS n")


TIER_Q = ("MATCH (a:Account) SET a.risk_tier = CASE WHEN a.risk_score >= 60 THEN 'HIGH' "
          "WHEN a.risk_score >= 35 THEN 'MEDIUM' ELSE 'LOW' END RETURN count(a) AS n")
WHITELIST_Q = ("MATCH (:Judgment {status: 'WHITELISTED_BENIGN'})-[:DECIDED]->(a:Account) "
               "SET a.risk_score = 0, a.risk_reasons = ['whitelisted_benign'] RETURN count(a) AS n")

# Step 2. Pure Cypher scoring. Uses only SENT topology, amounts and timestamps; never is_laundering*.
BLIND_SCORING = [
    ("init", "MATCH (a:Account) OPTIONAL MATCH ()-[i:SENT]->(a) WITH a, coalesce(sum(i.amount), 0) AS tin "
             "OPTIONAL MATCH (a)-[o:SENT]->() WITH a, tin, coalesce(sum(o.amount), 0) AS tout "
             "SET a.total_in = tin, a.total_out = tout, a.risk_score = 0, a.risk_reasons = [] RETURN count(a) AS n"),
    ("pass_through", "MATCH (a:Account) WHERE a.total_in > 0 AND a.total_out >= 0.75 * a.total_in "
                     "AND a.total_out <= 1.05 * a.total_in " + _add(30, "pass_through")),
    ("rapid_relay", "MATCH (a:Account) WHERE EXISTS { MATCH (s:Account)-[t1:SENT]->(a)-[t2:SENT]->(d:Account) "
                    "WHERE t2.ts >= t1.ts AND t2.ts - t1.ts <= 3600 } " + _add(25, "rapid_relay")),
    ("fan_burst", "MATCH (a:Account) OPTIONAL MATCH (s:Account)-[:SENT]->(a) WITH a, count(DISTINCT s) AS ns "
                  "OPTIONAL MATCH (a)-[:SENT]->(d:Account) WITH a, ns, count(DISTINCT d) AS nd "
                  "WHERE ns >= 3 OR nd >= 3 " + _add(20, "fan_burst")),
    ("circular", "MATCH (a:Account) WHERE EXISTS { MATCH (a)-[:SENT]->(b:Account)-[:SENT]->(a) WHERE a <> b } "
                 "OR EXISTS { MATCH (a)-[:SENT]->(b:Account)-[:SENT]->(c:Account)-[:SENT]->(a) "
                 "WHERE a <> b AND b <> c AND a <> c } " + _add(25, "circular")),
    ("whitelist", WHITELIST_Q),
    # Freeze first-pass scores so propagation reads them, not values updated mid-statement.
    ("snapshot", "MATCH (a:Account) SET a.base_score = a.risk_score RETURN count(a) AS n"),
    ("propagation", "MATCH (a:Account) WHERE EXISTS { MATCH (a)-[:SENT]-(h:Account) WHERE h.base_score >= 60 } "
                    "OR EXISTS { MATCH (a)-[:SENT]-(:Account)<-[:DECIDED]-(:Judgment {status: 'CONFIRMED_MULE'}) } "
                    "SET a.risk_score = CASE WHEN a.risk_score + 15 > 100 THEN 100 ELSE a.risk_score + 15 END, "
                    "a.risk_reasons = a.risk_reasons + ['neighbour_of_high_risk +15'] RETURN count(a) AS n"),
    ("whitelist_final", WHITELIST_Q),
    ("tier", TIER_Q),
]


def blind_score(db_path: Path, run_ts: str) -> dict:
    counts = {}
    for name, q in BLIND_SCORING:
        counts[name] = run_relate_cli(db_path, q)["data"][0]["n"]
    counts["judgments"] = run_relate_cli(db_path, (
        "MATCH (a:Account {risk_tier: 'HIGH'}) "
        "CREATE (j:Judgment {id: 'JDG-BLIND-' + a.id, name: 'JDG-BLIND-' + a.id, actor: 'blind-risk-scorer', "
        f"run_at: '{run_ts}', status: 'PREDICTED_HIGH_RISK', risk_score: a.risk_score, "
        "detectors: a.risk_reasons})-[:DECIDED]->(a) RETURN count(j) AS n"))["data"][0]["n"]
    return counts


def blind_attach_labels(parquet_path: str, db_path: Path, bundle: dict, w_lo: str, w_hi: str) -> dict:
    """Step 3a. Runs only after scoring. Reads held-out labels by Parquet row number and writes them to the .rl."""
    import duckdb  # lazy: verify_all imports this module without duckdb
    con = duckdb.connect(":memory:")
    con.execute("CREATE TEMP TABLE slice_rows (rn BIGINT)")
    con.executemany("INSERT INTO slice_rows VALUES (?)", [(t["row"],) for t in bundle["transactions"]])
    labels = dict(con.execute(f"""
        SELECT p.file_row_number, p."Is Laundering"
        FROM read_parquet('{parquet_path}', file_row_number = true) p JOIN slice_rows s ON p.file_row_number = s.rn
    """).fetchall())
    # Whole-window account base rate, so the triage step's own lift is visible too.
    # Plus the label rate of the triage filter's full candidate pool (same filter as blind_triage).
    win_accs, win_pos, cand, cand_pos = con.execute(f"""
        WITH w AS (SELECT "Account" AS fa, "Account.1" AS ta, "Amount Paid" AS amount, "Is Laundering" AS y
                   FROM read_parquet('{parquet_path}')
                   WHERE "Timestamp" >= '{w_lo}' AND "Timestamp" < '{w_hi}'
                     AND "Account" <> "Account.1" AND "Amount Paid" > 0),
             accs AS (SELECT fa AS acc, y FROM w UNION ALL SELECT ta, y FROM w),
             pos AS (SELECT DISTINCT acc FROM accs WHERE y = 1),
             i AS (SELECT to_acc AS acc, sum(amount) AS ti, count(*) AS ic FROM (SELECT ta AS to_acc, amount FROM w) GROUP BY 1),
             o AS (SELECT fa AS acc, sum(amount) AS tout, count(*) AS oc FROM w GROUP BY 1),
             c AS (SELECT acc FROM i JOIN o USING (acc)
                   WHERE tout / NULLIF(ti, 0) BETWEEN 0.70 AND 1.08 AND ic >= 2 AND oc >= 2)
        SELECT (SELECT count(DISTINCT acc) FROM accs), (SELECT count(*) FROM pos),
               (SELECT count(*) FROM c), (SELECT count(*) FROM c WHERE acc IN (SELECT acc FROM pos))
    """).fetchone()

    pos_accs = set()
    for t in bundle["transactions"]:
        t["is_laundering"] = labels[t["row"]] == 1
        if t["is_laundering"]:
            pos_accs.update((t["from_id"], t["to_id"]))
    for a in bundle["accounts"]:
        a["is_laundering_ground_truth"] = a["id"] in pos_accs
    ids = json.dumps(sorted(pos_accs)).replace('"', "'")
    pos_tx = json.dumps(sorted(t["tx_id"] for t in bundle["transactions"] if t["is_laundering"])).replace('"', "'")
    run_relate_cli(db_path, f"MATCH (a:Account) SET a.is_laundering_gt = a.id IN {ids} RETURN count(a) AS n")
    run_relate_cli(db_path, f"MATCH ()-[t:SENT]->() SET t.is_laundering = t.tx_id IN {pos_tx} RETURN count(t) AS n")
    return {"window_accounts": int(win_accs), "window_positive_accounts": int(win_pos),
            "candidate_accounts": int(cand), "candidate_positive_accounts": int(cand_pos)}


def _prf(selected: list, n_pos: int, base_rate: float) -> dict:
    tp = sum(1 for r in selected if r["gt"])
    prec = tp / len(selected) if selected else 0.0
    return {"flagged": len(selected), "tp": tp, "fp": len(selected) - tp, "precision": prec,
            "recall": tp / n_pos if n_pos else None, "lift": prec / base_rate if base_rate else None}


def blind_evaluate(db_path: Path, window_stats: dict) -> dict:
    """Step 3b. Post-hoc account-level evaluation of the frozen predictions."""
    rows = run_relate_cli(db_path, "MATCH (a:Account) RETURN a.id AS id, a.risk_score AS score, "
                                   "a.risk_tier AS tier, a.is_laundering_gt AS gt, a.is_seed AS seed")["data"]
    n_pos = sum(1 for r in rows if r["gt"])
    base = n_pos / len(rows) if rows else 0.0
    seeds = [r for r in rows if r["seed"]]
    return {
        "accounts": len(rows), "positives": n_pos, "base_rate": base,
        "tier_counts": {t: sum(1 for r in rows if r["tier"] == t) for t in ("HIGH", "MEDIUM", "LOW")},
        "high": _prf([r for r in rows if r["tier"] == "HIGH"], n_pos, base),
        "high_medium": _prf([r for r in rows if r["tier"] in ("HIGH", "MEDIUM")], n_pos, base),
        "seeds": _prf(seeds, n_pos, base),
        "window_base_rate": window_stats["window_positive_accounts"] / max(window_stats["window_accounts"], 1),
        "candidate_rate": window_stats["candidate_positive_accounts"] / max(window_stats["candidate_accounts"], 1),
        **window_stats,
    }


def write_blind_digest(path: Path, db_path: Path, bundle: dict, ev: dict, counts: dict, run_ts: str):
    m = bundle["meta"]
    na = "n/a (no positives in slice)"
    row = lambda name, r: (f"| {name} | {r['flagged']} | {r['tp']} | {r['fp']} | {r['precision']:.1%} | "
                           f"{na if r['recall'] is None else format(r['recall'], '.1%')} | "
                           f"{na if r['lift'] is None else format(r['lift'], '.2f') + 'x'} |")
    wr, cr = ev["window_base_rate"], ev["candidate_rate"]
    md = [
        "# RedString Blind (Unlabeled) Mule Risk Scan",
        "",
        f"- **Run:** `{run_ts}`",
        f"- **Window:** `{m['window_start']}` to `{m['window_end']}` UTC ({m['rows_in_window']:,} non-self Parquet transactions)",
        f"- **Triage:** {m['triage_candidates']:,} accounts matched the pass-through filter; top {m['seed_count']} kept as seeds (DuckDB `{m['duckdb_scan_ms']} ms`)",
        f"- **Case file:** `{db_path.name}` ({m['account_count']} accounts, {m['tx_count']} transactions, seeds + 1-hop neighbours)",
        f"- **Risk tiers:** HIGH {ev['tier_counts']['HIGH']}, MEDIUM {ev['tier_counts']['MEDIUM']}, LOW {ev['tier_counts']['LOW']}",
        f"- **`PREDICTED_HIGH_RISK` Judgments stamped:** {counts['judgments']}",
        "",
        "## Method",
        "1. DuckDB triage uses only sender, receiver, banks, `Amount Paid` and `Timestamp`. The selection SQL never reads `Is Laundering`. No synthetic rings are injected.",
        "2. RelateDB Cypher scores each `:Account` 0-100 from graph signals only. Labels are not in the store while scoring runs.",
        "   - Pass-through (out/in in 0.75..1.05): +30",
        "   - Rapid relay (in then out within 1h): +25",
        "   - Fan-in or fan-out (>= 3 distinct counterparties): +20",
        "   - Circular flow (2-hop or 3-hop cycle): +25",
        "   - Neighbour of a first-pass HIGH or `CONFIRMED_MULE` account: +15 (cap 100)",
        "   - `WHITELISTED_BENIGN` Judgment forces 0",
        "3. After scoring, the held-out IBM labels are joined by Parquet row number and written to `is_laundering_gt`. An account is positive if it takes part in at least one laundering transaction in the slice.",
        "",
        "## Signal Hits",
        "| Signal | Accounts |",
        "|---|---:|",
        *[f"| `{k}` | {counts[k]} |" for k in ("pass_through", "rapid_relay", "fan_burst", "circular", "propagation")],
        "",
        "## Blind Evaluation (account level)",
        "",
        f"- Base laundering rate in the blind slice: **{ev['base_rate']:.2%}** ({ev['positives']} of {ev['accounts']} accounts)",
        f"- Base laundering rate in the full window: **{wr:.3%}** ({ev['window_positive_accounts']:,} of {ev['window_accounts']:,} accounts)",
        f"- Rate in the full triage candidate pool: **{cr:.3%}** ({ev['candidate_positive_accounts']} of {ev['candidate_accounts']:,} accounts), "
        f"which is **{cr / wr:.2f}x** the window rate" if wr else "- Window has no positives.",
        "",
        "| Selection | Flagged | TP | FP | Precision | Recall (in slice) | Lift over slice base rate |",
        "|---|---:|---:|---:|---:|---:|---:|",
        row("HIGH", ev["high"]),
        row("HIGH + MEDIUM", ev["high_medium"]),
        row("Triage seeds only", ev["seeds"]),
        "",
        "## Limits",
        "- Recall is measured inside the slice only. Positives that the triage did not pull into the slice are not counted, so recall against the full window is lower.",
        "- IBM AMLworld HI-Small is simulated data. Results on real bank data can differ.",
        "- `Amount Paid` is mixed-currency, so pass-through ratios across currencies are approximate.",
        "- Thresholds were taken as specified and were not tuned on the labels.",
        "",
        "## How to Re-run",
        "```bash",
        "python3 scripts/daily_mule_scan.py --mode blind --out-rl data/cases/blind_scan_case.rl \\",
        "  --out-digest data/cases/blind_digest.md --out-json data/cases/blind_case.json [--date 2022-09-05] [--window-hours 24]",
        "```",
    ]
    path.write_text("\n".join(md) + "\n", encoding="utf-8")


def run_blind(args, window_start: datetime, out_rl: Path, out_digest: Path, out_json: Path):
    print(f"[1/4] Blind DuckDB triage of {args.parquet} (window {args.date} +{args.window_hours}h, no labels)...")
    bundle = blind_triage(args.parquet, window_start, args.window_hours)
    m = bundle["meta"]
    print(f"      {m['rows_in_window']:,} rows in window -> {m['triage_candidates']:,} candidates -> "
          f"{m['seed_count']} seeds -> {m['account_count']} accounts, {m['tx_count']} txs ({m['duckdb_scan_ms']} ms)")

    print(f"[2/4] Loading {out_rl} and scoring in RelateDB Cypher...")
    cypher_tmp = out_rl.with_suffix(".cypher")
    write_blind_cypher_seed(bundle, cypher_tmp)
    with open(cypher_tmp, "r", encoding="utf-8") as f:
        subprocess.run([RELATE_BIN, "query", "-d", str(out_rl), "--durability-mode", "everysecond"],
                       stdin=f, check=True, stdout=subprocess.DEVNULL)
    cypher_tmp.unlink()
    run_ts = datetime.now(timezone.utc).isoformat()
    counts = blind_score(out_rl, run_ts)
    print(f"      signals: " + ", ".join(f"{k}={counts[k]}" for k in
          ("pass_through", "rapid_relay", "fan_burst", "circular", "propagation", "judgments")))

    print("[3/4] Post-hoc evaluation against held-out labels...")
    ws = blind_attach_labels(args.parquet, out_rl, bundle, m["window_start"], m["window_end"])
    ev = blind_evaluate(out_rl, ws)
    for k in ("high", "high_medium", "seeds"):
        r = ev[k]
        print(f"      {k}: flagged={r['flagged']} TP={r['tp']} precision={r['precision']:.1%} "
              f"recall={r['recall']} lift={r['lift']} (slice base rate {ev['base_rate']:.2%})")
    write_blind_digest(out_digest, out_rl, bundle, ev, counts, run_ts)

    print(f"[4/4] Writing JSON bundle -> {out_json}")
    scores = {r["id"]: r for r in run_relate_cli(out_rl, "MATCH (a:Account) RETURN a.id AS id, a.risk_score AS "
                                                 "risk_score, a.risk_tier AS risk_tier, a.risk_reasons AS risk_reasons")["data"]}
    for a in bundle["accounts"]:
        s = scores[a["id"]]
        a.update(risk_score=s["risk_score"], risk_tier=s["risk_tier"], risk_reasons=s["risk_reasons"])
    bundle["blind_eval"] = ev
    out_json.write_text(json.dumps(bundle), encoding="utf-8")
    print(f"DONE! Digest: {out_digest} | Store: {out_rl}")


def main():
    parser = argparse.ArgumentParser(description="Proactive Daily Mule Scanner (Parquet -> Relate .rl)")
    parser.add_argument("--mode", choices=["demo", "blind"], default="demo",
                        help="demo: labeled slice + calibration rings (default). blind: label-free triage and scoring")
    parser.add_argument("--parquet", default="data/raw/ibm_hi_small_0.parquet")
    parser.add_argument("--date", default="2022-09-01",
                        help="Scan window start date YYYY-MM-DD, 00:00 UTC (default: 2022-09-01, first day of IBM HI-Small)")
    parser.add_argument("--window-hours", type=int, default=24, help="Scan window length in hours (default: 24)")
    parser.add_argument("--out-rl", help="default: data/cases/mule_daily_case.rl (blind: blind_scan_case.rl)")
    parser.add_argument("--out-digest", help="default: data/cases/daily_digest.md (blind: blind_digest.md)")
    parser.add_argument("--out-vault", default="data/cases/sar-vault", help="demo mode only")
    parser.add_argument("--out-json", help="default: web/public/data/mule_case.json (blind: data/cases/blind_case.json)")
    args = parser.parse_args()
    blind = args.mode == "blind"
    args.out_rl = args.out_rl or ("data/cases/blind_scan_case.rl" if blind else "data/cases/mule_daily_case.rl")
    args.out_digest = args.out_digest or ("data/cases/blind_digest.md" if blind else "data/cases/daily_digest.md")
    args.out_json = args.out_json or ("data/cases/blind_case.json" if blind else "web/public/data/mule_case.json")
    if args.window_hours <= 0:
        parser.error("--window-hours must be positive")
    try:
        window_start = datetime.strptime(args.date, "%Y-%m-%d").replace(tzinfo=timezone.utc)
    except ValueError:
        parser.error("--date must be YYYY-MM-DD")

    out_rl = Path(args.out_rl)
    out_digest = Path(args.out_digest)
    out_json = Path(args.out_json)
    out_rl.parent.mkdir(parents=True, exist_ok=True)
    out_json.parent.mkdir(parents=True, exist_ok=True)
    if out_rl.exists():
        out_rl.unlink()
    if blind:
        return run_blind(args, window_start, out_rl, out_digest, out_json)

    print(f"[1/5] Scanning {args.parquet} with DuckDB (window {args.date} +{args.window_hours}h)...")
    bundle = slice_ibm_parquet(args.parquet, window_start, args.window_hours)
    m = bundle["meta"]
    print(f"      Scanned {m['total_parquet_rows_scanned']:,} rows ({m['rows_in_window']:,} in window) in {m['duckdb_scan_ms']}ms -> {m['account_count']} accounts, {m['tx_count']} txs")

    cypher_tmp = out_rl.with_suffix(".cypher")
    print(f"[2/5] Materializing RelateDB single-file store {out_rl}...")
    write_cypher_seed(bundle, cypher_tmp)
    with open(cypher_tmp, "r", encoding="utf-8") as f:
        subprocess.run([RELATE_BIN, "query", "-d", str(out_rl), "--durability-mode", "everysecond"], stdin=f, check=True, stdout=subprocess.DEVNULL)

    print(f"[3/5] Running 4 bounded Cypher 25 mule detectors & stamping (:Judgment) nodes...")
    findings, flagged, benchmark = run_proactive_scan(out_rl, bundle, out_digest)
    for b in benchmark:
        print(f"      - {b['detector']}: flagged={b['flagged']} TP={b['tp']} FP={b['fp']} "
              f"precision={b['precision']:.1%} recall={b['recall']:.1%}")

    print(f"[4/5] Exporting Relate Markdown Vault SAR -> {args.out_vault}")
    n = export_sar_vault(out_rl, Path(args.out_vault))
    print(f"      Wrote {n} Account + {n} Judgment notes")

    bundle["proactive_scan"] = {
        "flagged_accounts": flagged,
        "detector_counts": {k: len(v) for k, v in findings.items()},
    }
    print(f"[5/5] Writing Browser WASM seed bundle -> {out_json}")
    out_json.write_text(json.dumps(bundle), encoding="utf-8")
    print(f"DONE! Digest: {out_digest} | Store: {out_rl} ({out_rl.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
