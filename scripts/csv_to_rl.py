#!/usr/bin/env python3
"""Transaction CSV -> RelateDB .rl, the same graph the browser builds from "Load Your Own CSV".

(:Account {id, holder_name, kind, source: 'csv-upload', is_laundering_gt})
-[:SENT {tx_id: 'CSV-<n>', amount, ts, currency, payment_format, status}]->(:Account)

Same column names and skip rules as web/src/csvImport.ts (from_id, to_id, amount, ts,
plus the optional holder_*, kind_*, illicit_*, currency, payment_format, status).
Writes two neo4j-admin style CSVs next to the output and runs `relate import`.

Usage: python3 scripts/csv_to_rl.py data/demo/demo_payments.csv data/cases/demo_payments.rl
"""

import csv
import datetime
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from daily_mule_scan import RELATE_BIN  # noqa: E402


def parse_ts(raw: str):
    if re.fullmatch(r"\d+(\.\d+)?", raw):
        n = float(raw)
        return int(n / 1000 if n > 1e12 else n)
    try:
        return int(datetime.datetime.fromisoformat(raw.replace("Z", "+00:00")).timestamp())
    except ValueError:
        return None


def convert(src: Path, accounts_csv: Path, sent_csv: Path) -> tuple[int, int, int]:
    holders: dict[str, list] = {}  # id -> [holder_name, kind, illicit]
    rows = skipped = 0
    with open(src, newline="") as f, open(sent_csv, "w", newline="") as out:
        r = csv.DictReader(f)
        w = csv.writer(out)
        w.writerow([":START_ID(Account)", ":END_ID(Account)", "tx_id", "amount:float", "ts:int",
                    "currency", "payment_format", "status"])
        for rec in r:
            g = lambda k: (rec.get(k) or "").strip()  # noqa: E731
            a, b = g("from_id"), g("to_id")
            try:
                amount = abs(float(re.sub(r"[^0-9.eE-]", "", g("amount"))))
            except ValueError:
                amount = 0
            ts = parse_ts(g("ts"))
            if not a or not b or a == b or not amount or ts is None:
                skipped += 1
                continue
            for acc, side in ((a, "from"), (b, "to")):
                h = holders.setdefault(acc, [g(f"holder_{side}") or acc, g(f"kind_{side}"), False])
                if re.fullmatch(r"(?i)true|1|yes", g(f"illicit_{side}")):
                    h[2] = True
            rows += 1
            w.writerow([a, b, f"CSV-{rows}", repr(amount), ts, g("currency") or "USD",
                        g("payment_format") or "Unknown", g("status")])
    with open(accounts_csv, "w", newline="") as out:
        w = csv.writer(out)
        w.writerow(["id:ID(Account)", "holder_name", "kind", "source", "is_laundering_gt:boolean"])
        for acc, (name, kind, bad) in holders.items():
            w.writerow([acc, name, kind, "csv-upload", "true" if bad else ""])
    return len(holders), rows, skipped


def main() -> None:
    src, dst = Path(sys.argv[1]), Path(sys.argv[2])
    if dst.exists():
        shutil.rmtree(dst) if dst.is_dir() else dst.unlink()
    with tempfile.TemporaryDirectory() as tmp:
        acc, sent = Path(tmp) / "accounts.csv", Path(tmp) / "sent.csv"
        n, e, skipped = convert(src, acc, sent)
        print(f"{n} accounts, {e} transfers, {skipped} rows skipped")
        subprocess.run([RELATE_BIN, "import", "--database", str(dst), "--nodes", f"Account={acc}",
                        "--relationships", f"SENT={sent}"], check=True, stdout=subprocess.DEVNULL)
    print(f"wrote {dst}")


if __name__ == "__main__":
    main()
