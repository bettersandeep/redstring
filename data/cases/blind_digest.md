# RedString Blind (Unlabeled) Mule Risk Scan

- **Run:** `2026-12-09T21:35:03.845906+00:00`
- **Window:** `2022/09/01 00:00` to `2022/09/02 00:00` UTC (607,511 non-self Parquet transactions)
- **Triage:** 3,101 accounts matched the pass-through filter; top 80 kept as seeds (DuckDB `274.6 ms`)
- **Case file:** `blind_scan_case.rl` (682 accounts, 1200 transactions, seeds + 1-hop neighbours)
- **Risk tiers:** HIGH 12, MEDIUM 47, LOW 623
- **`PREDICTED_HIGH_RISK` Judgments stamped:** 12

## Method
1. DuckDB triage uses only sender, receiver, banks, `Amount Paid` and `Timestamp`. The selection SQL never reads `Is Laundering`. No synthetic rings are injected.
2. RelateDB Cypher scores each `:Account` 0-100 from graph signals only. Labels are not in the store while scoring runs.
   - Pass-through (out/in in 0.75..1.05): +30
   - Rapid relay (in then out within 1h): +25
   - Fan-in or fan-out (>= 3 distinct counterparties): +20
   - Circular flow (2-hop or 3-hop cycle): +25
   - Neighbour of a first-pass HIGH or `CONFIRMED_MULE` account: +15 (cap 100)
   - `WHITELISTED_BENIGN` Judgment forces 0
3. After scoring, the held-out IBM labels are joined by Parquet row number and written to `is_laundering_gt`. An account is positive if it takes part in at least one laundering transaction in the slice.

## Signal Hits
| Signal | Accounts |
|---|---:|
| `pass_through` | 27 |
| `rapid_relay` | 42 |
| `fan_burst` | 83 |
| `circular` | 0 |
| `propagation` | 89 |

## Blind Evaluation (account level)

- Base laundering rate in the blind slice: **0.00%** (0 of 682 accounts)
- Base laundering rate in the full window: **0.183%** (504 of 274,915 accounts)
- Rate in the full triage candidate pool: **0.193%** (6 of 3,101 accounts), which is **1.06x** the window rate

| Selection | Flagged | TP | FP | Precision | Recall (in slice) | Lift over slice base rate |
|---|---:|---:|---:|---:|---:|---:|
| HIGH | 12 | 0 | 12 | 0.0% | n/a (no positives in slice) | n/a (no positives in slice) |
| HIGH + MEDIUM | 59 | 0 | 59 | 0.0% | n/a (no positives in slice) | n/a (no positives in slice) |
| Triage seeds only | 80 | 0 | 80 | 0.0% | n/a (no positives in slice) | n/a (no positives in slice) |

## Limits
- Recall is measured inside the slice only. Positives that the triage did not pull into the slice are not counted, so recall against the full window is lower.
- IBM AMLworld HI-Small is simulated data. Results on real bank data can differ.
- `Amount Paid` is mixed-currency, so pass-through ratios across currencies are approximate.
- Thresholds were taken as specified and were not tuned on the labels.

## How to Re-run
```bash
python3 scripts/daily_mule_scan.py --mode blind --out-rl data/cases/blind_scan_case.rl \
  --out-digest data/cases/blind_digest.md --out-json data/cases/blind_case.json [--date 2022-09-05] [--window-hours 24]
```
