# RedString Proactive Daily Mule Digest

- **Run Timestamp:** `2026-12-09T05:12:42.890746+00:00`
- **Scan Window:** `2022/09/01 00:00` to `2022/09/02 00:00` UTC (24h, 1,114,921 Parquet rows in window)
- **Source Parquet:** `ibm_hi_small_0.parquet` (4,150,000 rows scanned by DuckDB in `443.9 ms`)
- **RelateDB Case File:** `mule_daily_case.rl` (825 accounts, 855 transactions)
- **Proactively Flagged Accounts:** **14** (`(:Judgment)` audit nodes stamped inside `.rl`)
- **SAR Markdown Vault:** `sar-vault/` (one `.md` per flagged `Account` and `Judgment`)

## Detector Summary
| Detector | Matches |
|---|---:|
| `rapid_passthrough_chain` | 2 |
| `fan_in_smurfing_hub` | 1 |
| `time_ordered_cycle` | 1 |
| `shared_herder_infra` | 5 |

## Benchmark vs Ground Truth (`is_laundering_gt`)

Account-level scores. Recall denominator = all 173 ground-truth laundering accounts loaded in this case file.
Ground truth comes from IBM AMLworld labels plus the synthetic calibration rings, so precision is optimistic and recall is the honest gap.

| Detector | Flagged | TP | FP | Precision | Recall |
|---|---:|---:|---:|---:|---:|
| `rapid_passthrough_chain` | 3 | 3 | 0 | 100.0% | 1.7% |
| `fan_in_smurfing_hub` | 1 | 1 | 0 | 100.0% | 0.6% |
| `time_ordered_cycle` | 4 | 4 | 0 | 100.0% | 2.3% |
| `shared_herder_infra` | 14 | 14 | 0 | 100.0% | 8.1% |
| `ALL (union)` | 14 | 14 | 0 | 100.0% | 8.1% |

## How to Re-run
```bash
python3 scripts/daily_mule_scan.py                                # default: 24h window from 2022-09-01 00:00 UTC
python3 scripts/daily_mule_scan.py --date 2022-09-05              # scan another day
python3 scripts/daily_mule_scan.py --date 2022-09-05 --window-hours 72
```
- `--date YYYY-MM-DD`: window start (00:00 UTC). IBM HI-Small covers 2022-09-01 to 2022-09-14.
- `--window-hours N`: window length in hours (default 24). Synthetic calibration rings land at 08:00 into the window, so use N >= 10 to keep them.

## Next Step for Analyst
1. Open `mule_daily_case.rl` in **RedString** (Browser WASM or `relate -d mule_daily_case.rl`) to inspect flagged rings, merge fuzzy duplicate identities, run the Evasion Lab, and compute Freeze Blast Radius.
2. Review the SAR vault in Obsidian or query it directly:
   `relate --snapshot-format markdown --markdown-body-properties text -d data/cases/sar-vault "MATCH (j:Judgment)-[:DECIDED]->(a:Account) RETURN j.name, a.name LIMIT 5"`
3. Escalate confirmed rings with full graph provenance to **MHA (I4C) / RBI / Cyber Police**.
