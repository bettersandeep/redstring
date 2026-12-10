# Blind Triage v2: Pre-registered Evaluation

Protocol: [blind_triage_v2_protocol.md](blind_triage_v2_protocol.md), committed before any v2 code read labels.
Code: `scripts/blind_triage_v2.py`.
Machine-readable results: [blind_triage_v2.json](blind_triage_v2.json).
The evaluation ran once.
Frozen ranked lists (all methods, all windows) hash to sha256 `954458f1d5e513eedf72520f7e8ecb0e3b377fb78bb9827bd33a3dbae5e3bbfa` before the label column was opened.
v1 results in [blind_digest.md](blind_digest.md) are unchanged.

## Headline

- v2 does not beat v1.
- On the primary pool (W1 to W3), v2 flags 300 accounts and 6 are laundering accounts: precision 2.00% (95% Wilson 0.92% to 4.29%), lift 3.29x (1.51x to 7.06x) over the pooled base rate of 0.608%.
- v1, run on the same 72h windows at the same K, gets 11 of 300: precision 3.67% (2.06% to 6.45%), lift 6.03x (3.39x to 10.60x).
- Random over all accounts gets 3 of 300: 1.00% (0.34% to 2.90%), lift 1.65x.
- Random over the v2 eligible pool gets 1 of 300: 0.33% (0.06% to 1.86%), lift 0.55x.
- The v2 case neighbourhood (seeds plus capped 2-hop expansion) holds 1,393 accounts with 40 positives: 2.87% (2.12% to 3.89%), lift 4.72x (3.48x to 6.39x).

## Hypotheses (primary pool)

| Hypothesis | Result |
|---|---|
| H1: v2 Wilson lower bound above the base rate | Holds: 0.92% > 0.608% |
| H2: v2 above v1 | Fails: v2 2.00% < v1 3.67%; intervals overlap, so not distinguishable |
| H3: v2 above random (eligible) | Not distinguishable: 2.00% vs 0.33%; intervals overlap (0.92% to 4.29% vs 0.06% to 1.86%) |

## Pooled results

Primary pool: W1, W2, W3 (873,500 account-windows, 5,310 positives, base rate 0.608%).

| Method | TP / flagged | Precision (95% CI) | Lift (95% CI) | Recall (95% CI) |
|---|---:|---:|---:|---:|
| v2 | 6 / 300 | 2.00% (0.92-4.29%) | 3.29x (1.51-7.06x) | 0.11% (0.05-0.25%) |
| v1 (72h, K=100) | 11 / 300 | 3.67% (2.06-6.45%) | 6.03x (3.39-10.60x) | 0.21% (0.12-0.37%) |
| Random (all) | 3 / 300 | 1.00% (0.34-2.90%) | 1.65x (0.56-4.77x) | 0.06% (0.02-0.17%) |
| Random (eligible) | 1 / 300 | 0.33% (0.06-1.86%) | 0.55x (0.10-3.07x) | 0.02% (0.00-0.11%) |
| v2 case neighbourhood | 40 / 1,393 | 2.87% (2.12-3.89%) | 4.72x (3.48-6.39x) | 0.75% (0.55-1.02%) |

Secondary pool: all 5 windows (873,882 account-windows, 5,691 positives, base rate 0.651%).

| Method | TP / flagged | Precision (95% CI) | Lift (95% CI) | Recall (95% CI) |
|---|---:|---:|---:|---:|
| v2 | 8 / 302 | 2.65% (1.35-5.14%) | 4.07x (2.07-7.89x) | 0.14% (0.07-0.28%) |
| v1 (72h, K=100) | 11 / 300 | 3.67% (2.06-6.45%) | 5.63x (3.16-9.90x) | 0.19% (0.11-0.35%) |
| Random (all) | 120 / 417 | 28.78% (24.64-33.30%) | 44.19x (37.84-51.13x) | 2.11% (1.77-2.52%) |
| Random (eligible) | 3 / 302 | 0.99% (0.34-2.88%) | 1.53x (0.52-4.42x) | 0.05% (0.02-0.15%) |
| v2 case neighbourhood | 48 / 1,401 | 3.43% (2.59-4.51%) | 5.26x (3.98-6.93x) | 0.84% (0.64-1.12%) |

The secondary pool is dominated by the low-traffic tail (W4, W5), where almost every account is a laundering account.
That is why random (all) looks strong there.
It is the reason the protocol fixed W1 to W3 as the primary pool before labels were read.

## Per window

| Window | Edges | Accounts | Positives | Base rate | v2 eligible | v2 | v1 | Random (all) | Random (eligible) | Case |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| W1 09-01 | 1,549,530 | 394,999 | 1,680 | 0.43% | 32,598 | 1/100 | 1/100 | 0/100 | 0/100 | 11/544 |
| W2 09-04 | 1,147,005 | 244,221 | 1,991 | 0.82% | 17,360 | 3/100 | 5/100 | 1/100 | 0/100 | 16/425 |
| W3 09-07 | 881,101 | 234,280 | 1,639 | 0.70% | 15,169 | 2/100 | 5/100 | 2/100 | 1/100 | 13/424 |
| W4 09-10 (tail) | 302 | 365 | 364 | 99.73% | 2 | 2/2 | 0/0 | 100/100 | 2/2 | 8/8 |
| W5 09-13 (tail) | 12 | 17 | 17 | 100.00% | 0 | 0/0 | 0/0 | 17/17 | 0/0 | 0/0 |

Per-window precision intervals at n=100 are wide.
For example, W2 v2 is 3.00% (1.03% to 8.45%) and W2 v1 is 5.00% (2.15% to 11.18%).
Every per-window interval, with lift intervals, is in the JSON.

## Honest reading

- The v2 rules fixed the stated v1 flaws (hub ranking, mixed currency, no dwell, hash sampling), and the result did not improve.
- The v2 eligible pool is not enriched: random draws from it hit 1 in 300, below the base rate.
- Same-currency relay within 1 hour at 2 to 15 counterparties is common in benign IBM traffic: 15,000 to 33,000 accounts per window pass it.
- The v2 score lifts precision inside that pool (2.00% vs 0.33%), but the intervals overlap, so this is not shown.
- The top of the v2 list is almost saturated: scores above 0.85 in W1, mostly accounts with 2 to 3 counterparties and 1 to 2 relays.
  At that point the tie-breaks decide the list, and they carry little signal.
- v1 does better on 72h windows than it did on its own 24h window (11 of 300 here, 0 of 80 in `blind_digest.md`).
  This v1 run is not the shipped v1: it uses the 72h window and K=100 from this protocol.
- The capped neighbourhood around the v2 seeds is the most useful output: 4.72x lift with a tight interval.
  This matches the reactive benchmark: graph expansion from a seed is where RedString is strong, and blind seed selection is weak.
- Recall is tiny for every method (at most 0.21% of window positives at K=100). No blind rule here is a detector.
- Plain conclusion: blind triage on IBM HI-Small with simple label-free rules gives a few-fold lift at best. RedString should stay positioned as the investigation desk downstream of detection.

## Limitations

- IBM AMLworld HI-Small is simulated. Real mule behaviour can differ.
- Account identity is the account string, not (bank, account), as in v1 and the reactive benchmark.
- An account is positive if it touches any laundering edge in the window, so victims and collectors count, not only mules.
- Lift intervals treat the base rate as fixed.
- H2 and H3 use interval overlap, which is conservative. No formal two-proportion test was pre-registered, so none is reported.
- With 300 flagged accounts per method, a difference of a few hits is within noise.
- Only K=100 was pre-registered. No other K was run.

## How to re-run

```bash
python3 scripts/blind_triage_v2.py --parquet data/raw/ibm_hi_small_0.parquet
```

The run is deterministic: the same Parquet gives the same frozen-list hash.
