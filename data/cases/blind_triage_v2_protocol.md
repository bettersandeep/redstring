# Blind Triage v2: Pre-registered Protocol

Status: pre-registered.
This file was committed before any v2 code read the `Is Laundering` column.
The rules below come from domain knowledge of money mules and from the known flaws of v1.
They were not tuned on labels.
The rules must not change after results are seen.
Code bugs (code that does not match this file) may be fixed, and each fix is logged under "Deviations".

## What was looked at before this file

- The Parquet schema, the min and max `Timestamp`, and the row count per calendar day.
- No label column was read for this protocol.
- Rows per day: 2022-09-01 to 2022-09-08 carry the traffic (207k to 1.11M rows per day).
- 2022-09-09 to 2022-09-14 hold only 859 rows in total (a low-traffic tail).
- 57,795 rows have `Payment Currency` different from `Receiving Currency`.

## Data

- Source: `data/raw/ibm_hi_small_0.parquet` (IBM AMLworld HI-Small, simulated), read only.
- Edges kept: `Account <> Account.1`, `Amount Paid > 0`, `Amount Received > 0`.
- Account identity: the `Account` / `Account.1` string (same as v1 and the reactive benchmark).
- Time: `Timestamp` parsed as UTC, minute resolution.

## Evaluation windows (fixed rule)

- Non-overlapping 72h windows, starting at 2022-09-01 00:00 UTC, step 72h, while the window start is before the last timestamp.
- This gives 5 windows: W1 09-01, W2 09-04, W3 09-07, W4 09-10, W5 09-13 (W5 ends at the data end, 09-14 18:32).
- Primary pool: windows with at least 10,000 kept edges (decided from row counts above, not labels). This is W1, W2, W3.
- Secondary pool: all 5 windows.
- Both pools are always reported, plus every window on its own.
- Every method sees one window at a time and never sees data from outside it.

## Ground truth (used only by the evaluation step)

- An account is positive in a window if it is the sender or receiver of at least one kept edge in that window with `Is Laundering = 1`.
- Window base rate = positive accounts / all accounts on a kept edge in that window.

## v2 triage rules (label-free)

Per window W and account a:

1. `deg(a)` = number of distinct counterparties of a in W (senders to a, union receivers from a).
2. Inflows of a use `Amount Received` and `Receiving Currency`.
   Outflows of a use `Amount Paid` and `Payment Currency`.
3. Relay outflow: an outflow o of a for which there is an inflow i of a with
   - same currency (`i.Receiving Currency = o.Payment Currency`),
   - dwell `0 <= o.ts - i.ts <= 3600` seconds,
   - `o.receiver <> i.sender` (money moves on, not back).
   Dwell of o = `o.ts` minus the latest such `i.ts`.
4. `relay_share(a)` = sum `Amount Paid` of relay outflows / sum `Amount Paid` of all outflows.
5. `pt_ratio(a)` = `sum_c min(in_c, out_c) / sum_c max(in_c, out_c)`, where `in_c` is the sum of `Amount Received` in currency c and `out_c` is the sum of `Amount Paid` in currency c.
   It is 1 for a perfect same-currency pass-through and 0 when nothing in a currency goes back out in that currency.
6. Eligible: `2 <= deg(a) <= 15` and at least one relay outflow.
   Accounts above 15 counterparties (merchants, aggregators, hubs) are excluded.
7. Score: `score(a) = pt_ratio(a) * relay_share(a)`, in [0, 1].
8. Order: score descending, then number of relay outflows descending, then minimum dwell ascending, then `md5(account)` ascending.
9. Top-K: K = 100 per window. If fewer than 100 accounts are eligible, all eligible accounts are flagged.

## Neighbourhood expansion (case file, secondary metric)

- No hash sampling and no edge limit.
- Case = the top-K seeds, plus every sender to and receiver from a seed in W (hop 1, all edges),
  plus every receiver of an outflow from a hop-1 receiver b, where the outflow is at or after the earliest seed-to-b edge (hop 2, forward in time).
- Supernode cap: a hop-1 receiver with more than 50 distinct counterparties in W stays in the case but is not expanded.

## Baselines at equal K

- v1: the v1 triage rule run on the same 72h window: accounts with `in_cnt >= 2`, `out_cnt >= 2` and `total_out / total_in` in 0.70..1.08 (both on `Amount Paid`), ordered by `unique_senders + unique_receivers` desc, `in_cnt + out_cnt` desc, first-in to first-out dwell asc (nulls last), account asc. Top 100.
- Random (all): 100 accounts from all accounts in W, ordered by `md5(account || ':' || window_start)`.
- Random (eligible): 100 accounts from the v2 eligible pool, same hash order. This shows what the v2 score adds over the v2 filter alone.

## Metrics

- Precision@K = TP / flagged, with a 95% Wilson interval.
- Recall = TP / window positives, with a 95% Wilson interval.
- Lift = precision / window base rate. The interval is the Wilson precision interval divided by the base rate (base rate taken as fixed; its n is in the hundreds of thousands).
- Pooled: sum TP / sum flagged, sum TP / sum positives, and pooled base rate = sum positives / sum accounts (account-window pairs).
- Secondary: case size, positives in case, case precision and recall of window positives.

## Hypotheses (judged on the primary pool)

- H1: v2 pooled precision@K has a Wilson lower bound above the pooled base rate.
- H2: v2 pooled precision@K is above v1. "Clearly better" only if the Wilson intervals do not overlap; otherwise "not distinguishable".
- H3: v2 pooled precision@K is above random (eligible), same rule as H2.

## Label isolation

- The triage SQL selects explicit columns and never names `Is Laundering`.
- The ranked lists for all methods and windows are written to memory and frozen before a separate evaluation function opens the label column.
- The evaluation runs once. Its output is reported as is: better, same or worse.

## Deviations

No rule was changed after results were seen.

1. Before the label run, a label-free dry run of the triage crashed on W5 (0 eligible accounts, empty seed list in the case expansion).
   Fix: the case expansion returns an empty case for an empty seed list.
   This matches the protocol ("all eligible accounts are flagged", here none).
2. An editing slip removed the `eligible` count from the per-window JSON before the label run.
   The counts are label-free and were printed in the run log; they were restored into the JSON from that log and the code was fixed.
   The evaluation was not re-run.
