#!/usr/bin/env python3
"""Build a RelateDB (.rl) case store directly from Parquet (or CSV / CSV.GZ) files.

Supports two modes:
1. Multi-table Parquet (fastest, zero intermediate conversion):
   python3 scripts/parquet_to_rl.py --out case.rl \
     --accounts accounts.parquet --sent sent.parquet \
     --devices devices.parquet --used-device used_device.parquet \
     --locations locations.parquet --at-location at_location.parquet

2. Single edge-list file (.parquet, .csv, or .csv.gz) with optional device/location columns:
   python3 scripts/parquet_to_rl.py --edges txns.parquet --out case.rl [--hash-pii] [--stamp-exposure]
"""

from __future__ import annotations

import argparse
import csv
import datetime
import gzip
import hashlib
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from daily_mule_scan import RELATE_BIN  # noqa: E402


def parse_ts(raw: object) -> int | None:
    if raw is None:
        return None
    if isinstance(raw, (int, float)):
        n = float(raw)
        return int(n / 1000 if n > 1e12 else n)
    if isinstance(raw, datetime.datetime):
        return int(raw.timestamp())
    text = str(raw).strip()
    if not text:
        return None
    if re.fullmatch(r"\d+(\.\d+)?", text):
        n = float(text)
        return int(n / 1000 if n > 1e12 else n)
    try:
        return int(datetime.datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp())
    except ValueError:
        return None


def make_hasher(salt: str):
    cache: dict[tuple[str, str], str] = {}

    def token(prefix: str, value: str) -> str:
        key = (prefix, value)
        if key not in cache:
            digest = hashlib.sha256(f"{salt}:{prefix}:{value}".encode("utf-8")).hexdigest()[:12]
            cache[key] = f"{prefix}-{digest}"
        return cache[key]

    return token, cache


def iter_edge_rows(path: Path):
    suffix = "".join(path.suffixes).lower()
    if suffix.endswith(".parquet"):
        try:
            import pyarrow.parquet as pq
        except ImportError as exc:
            raise SystemExit("pyarrow is required to read single-file Parquet edge lists.") from exc
        pf = pq.ParquetFile(path)
        for batch in pf.iter_batches(batch_size=50_000):
            cols = batch.to_pydict()
            n = batch.num_rows
            keys = list(cols.keys())
            for i in range(n):
                yield {k: cols[k][i] for k in keys}
        return

    opener = gzip.open if suffix.endswith(".gz") else open
    with opener(path, "rt", encoding="utf-8", newline="") as handle:
        reader = csv.DictReader(handle)
        for row in reader:
            yield row


def import_multi_table(args: argparse.Namespace, dst: Path) -> None:
    cmd = [RELATE_BIN, "import", "--database", str(dst)]
    if args.accounts:
        cmd += [
            "--nodes",
            "Account={id:ID(Account)=id; holder_name; kind; source; is_laundering_gt:boolean=is_laundering_gt},"
            + str(args.accounts),
        ]
    if args.devices:
        cmd += ["--nodes", f"Device={{id:ID(Device)=id; device_type}},{args.devices}"]
    if args.locations:
        cmd += ["--nodes", f"Location={{id:ID(Location)=id; city; country}},{args.locations}"]
    if args.sent:
        cmd += [
            "--relationships",
            "SENT={:START_ID(Account)=from_id; :END_ID(Account)=to_id; tx_id; amount:float=amount; "
            "ts:int=ts; currency; payment_format; status},"
            + str(args.sent),
        ]
    if args.used_device:
        cmd += [
            "--relationships",
            "USED_DEVICE={:START_ID(Account)=account_id; :END_ID(Device)=device_id; "
            "first_seen:int=first_seen; last_seen:int=last_seen},"
            + str(args.used_device),
        ]
    if args.at_location:
        cmd += [
            "--relationships",
            "AT_LOCATION={:START_ID(Account)=account_id; :END_ID(Location)=location_id; "
            "ip_prefix; ts:int=ts},"
            + str(args.at_location),
        ]
    subprocess.run(cmd, check=True)


def import_single_edges(args: argparse.Namespace, dst: Path) -> None:
    src = Path(args.edges)
    salt = args.pii_salt or os.environ.get("REDSTRING_PII_SALT", "redstring-frm-poc")
    token, pii_cache = make_hasher(salt)

    accounts: dict[str, list] = {}
    devices: set[str] = set()
    locations: set[str] = set()
    used_device_seen: dict[tuple[str, str], list[int]] = {}
    at_location_seen: dict[tuple[str, str], tuple[str, int]] = {}
    rows = 0
    skipped = 0

    with tempfile.TemporaryDirectory() as tmp:
        tmp_dir = Path(tmp)
        acc_csv = tmp_dir / "accounts.csv"
        sent_csv = tmp_dir / "sent.csv"
        dev_csv = tmp_dir / "devices.csv"
        used_dev_csv = tmp_dir / "used_device.csv"
        loc_csv = tmp_dir / "locations.csv"
        at_loc_csv = tmp_dir / "at_location.csv"

        with open(sent_csv, "w", encoding="utf-8", newline="") as out_f:
            writer = csv.writer(out_f)
            writer.writerow(
                [":START_ID(Account)", ":END_ID(Account)", "tx_id", "amount:float", "ts:int",
                 "currency", "payment_format", "status"]
            )
            for rec in iter_edge_rows(src):
                def get(key: str) -> str:
                    val = rec.get(key)
                    return "" if val is None else str(val).strip()

                raw_from = get("from_id")
                raw_to = get("to_id")
                try:
                    amount = abs(float(re.sub(r"[^0-9.eE-]", "", get("amount"))))
                except ValueError:
                    amount = 0.0
                ts = parse_ts(rec.get("ts"))
                if not raw_from or not raw_to or raw_from == raw_to or not amount or ts is None:
                    skipped += 1
                    continue

                a = token("ACCT", raw_from) if args.hash_pii else raw_from
                b = token("ACCT", raw_to) if args.hash_pii else raw_to

                for raw_id, acc_id, side in ((raw_from, a, "from"), (raw_to, b, "to")):
                    raw_holder = get(f"holder_{side}") or raw_id
                    holder = token("HOLDER", raw_holder) if args.hash_pii else raw_holder
                    entry = accounts.setdefault(acc_id, [holder, get(f"kind_{side}"), False])
                    if re.fullmatch(r"(?i)true|1|yes", get(f"illicit_{side}")):
                        entry[2] = True

                    raw_dev = get(f"device_{side}") or (get("device_id") if side == "from" else "")
                    if raw_dev:
                        dev_id = token("DEV", raw_dev) if args.hash_pii else raw_dev
                        devices.add(dev_id)
                        bounds = used_device_seen.get((acc_id, dev_id))
                        if bounds is None:
                            used_device_seen[(acc_id, dev_id)] = [ts, ts]
                        else:
                            if ts < bounds[0]:
                                bounds[0] = ts
                            if ts > bounds[1]:
                                bounds[1] = ts

                    raw_loc = get(f"location_{side}") or (get("location") if side == "from" else "")
                    if raw_loc:
                        locations.add(raw_loc)
                        at_location_seen[(acc_id, raw_loc)] = (get("ip_prefix"), ts)

                rows += 1
                writer.writerow(
                    [a, b, f"TX-{rows}", repr(amount), ts, get("currency") or "USD",
                     get("payment_format") or "Unknown", get("status")]
                )

        with open(acc_csv, "w", encoding="utf-8", newline="") as out_f:
            writer = csv.writer(out_f)
            writer.writerow(["id:ID(Account)", "holder_name", "kind", "source", "is_laundering_gt:boolean"])
            for acc_id, (name, kind, bad) in accounts.items():
                writer.writerow([acc_id, name, kind, "parquet-import", "true" if bad else ""])

        cmd = [
            RELATE_BIN, "import", "--database", str(dst),
            "--nodes", f"Account={acc_csv}",
            "--relationships", f"SENT={sent_csv}",
        ]

        if devices:
            with open(dev_csv, "w", encoding="utf-8", newline="") as out_f:
                writer = csv.writer(out_f)
                writer.writerow(["id:ID(Device)"])
                for dev_id in sorted(devices):
                    writer.writerow([dev_id])
            with open(used_dev_csv, "w", encoding="utf-8", newline="") as out_f:
                writer = csv.writer(out_f)
                writer.writerow([":START_ID(Account)", ":END_ID(Device)", "first_seen:int", "last_seen:int"])
                for (acc_id, dev_id), (first_ts, last_ts) in used_device_seen.items():
                    writer.writerow([acc_id, dev_id, first_ts, last_ts])
            cmd += ["--nodes", f"Device={dev_csv}", "--relationships", f"USED_DEVICE={used_dev_csv}"]

        if locations:
            with open(loc_csv, "w", encoding="utf-8", newline="") as out_f:
                writer = csv.writer(out_f)
                writer.writerow(["id:ID(Location)"])
                for loc_id in sorted(locations):
                    writer.writerow([loc_id])
            with open(at_loc_csv, "w", encoding="utf-8", newline="") as out_f:
                writer = csv.writer(out_f)
                writer.writerow([":START_ID(Account)", ":END_ID(Location)", "ip_prefix", "ts:int"])
                for (acc_id, loc_id), (ip_prefix, ts) in at_location_seen.items():
                    writer.writerow([acc_id, loc_id, ip_prefix, ts])
            cmd += ["--nodes", f"Location={loc_csv}", "--relationships", f"AT_LOCATION={at_loc_csv}"]

        subprocess.run(cmd, check=True)
        print(
            f"Imported {len(accounts)} accounts, {len(devices)} devices, {len(locations)} locations, "
            f"{rows} transfers ({skipped} skipped) -> {dst}"
        )

    if args.hash_pii and args.pii_map:
        with open(args.pii_map, "w", encoding="utf-8", newline="") as out_f:
            writer = csv.writer(out_f)
            writer.writerow(["prefix", "raw_value", "token"])
            for (prefix, raw_val), tok in sorted(pii_cache.items()):
                writer.writerow([prefix, raw_val, tok])
        print(f"Wrote PII lookup map to {args.pii_map}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Import Parquet or CSV transactions into RelateDB.")
    parser.add_argument("--out", required=True, help="Output .rl database path")
    parser.add_argument("--edges", help="Single transaction edge file (.parquet, .csv, .csv.gz)")
    parser.add_argument("--accounts", help="Multi-table Account Parquet path")
    parser.add_argument("--sent", help="Multi-table SENT Parquet path")
    parser.add_argument("--devices", help="Multi-table Device Parquet path")
    parser.add_argument("--used-device", help="Multi-table USED_DEVICE Parquet path")
    parser.add_argument("--locations", help="Multi-table Location Parquet path")
    parser.add_argument("--at-location", help="Multi-table AT_LOCATION Parquet path")
    parser.add_argument("--hash-pii", action="store_true", help="Hash account, holder, and device IDs")
    parser.add_argument("--pii-salt", help="Salt for PII hashing (or set REDSTRING_PII_SALT)")
    parser.add_argument("--pii-map", help="Optional path to save raw-to-token PII lookup CSV")
    parser.add_argument("--stamp-exposure", action="store_true", help="Pre-stamp Convicted Exposure suspects")
    args = parser.parse_args()

    dst = Path(args.out)
    if dst.exists():
        shutil.rmtree(dst) if dst.is_dir() else dst.unlink()

    if args.edges:
        import_single_edges(args, dst)
    elif args.accounts and args.sent:
        import_multi_table(args, dst)
    else:
        raise SystemExit("Provide either --edges FILE or both --accounts and --sent Parquet files.")

    if args.stamp_exposure:
        subprocess.run(
            [RELATE_BIN, "run", "redstring", "exposure", "--min-convicted", "2",
             "--min-transfers", "3", "--stamp", "-d", str(dst)],
            check=True,
        )


if __name__ == "__main__":
    main()
