# Reactive Seed-to-Ring Recovery Benchmark

Dataset: `ibm_hi_small_0.parquet` (IBM AMLworld HI-Small, simulated, labelled).
All 4,150,000 Parquet rows were scanned with DuckDB in 0.4s.
After self-transfers and zero amounts were removed, 3,577,950 edges remain over 13.8 days.

## Setup

- Accounts: 415,439. Labelled laundering accounts (either end of a laundering edge): 5,044.
- Account base rate over the full dataset: **1.214%**.
- Note: the 0.183% figure in the README is the base rate for one 24h window. It does not apply to all 14 days, so this benchmark uses the measured full-dataset rate.
- Seeds: 150 laundering senders, sorted by `md5(account)` (deterministic, no hand-picking).
- Ground truth ring per seed: accounts reachable by at most 2 outgoing laundering edges (mean 2.07, median 1).
- Expansion never reads labels. Labels are used only to pick seeds and to score.
- Supernode cap: a middle account with more than 200 distinct counterparties stays in the case but is not expanded. 15 accounts in the dataset are above the cap.

## Results (2 hops from each seed)

| Method | Mean review | Median | Max | Recall (mean) | Recall (pooled) | Precision (mean) | Lift (mean) | Lift (pooled) | Full ring found |
|---|---|---|---|---|---|---|---|---|---|
| `unfiltered` | 7.6 | 3.5 | 109 | 100.0% | 100.0% | 50.24% | 41.38x | 24.19x | 150/150 |
| `temporal_only` | 6.3 | 3 | 91 | 98.2% | 95.2% | 59.30% | 48.84x | 27.48x | 144/150 |
| `cap_only` | 7.6 | 3.5 | 109 | 100.0% | 100.0% | 50.24% | 41.38x | 24.19x | 150/150 |
| `redstring` | 6.3 | 3 | 91 | 98.2% | 95.2% | 59.30% | 48.84x | 27.48x | 144/150 |
| `random_budget` | 6.3 | 3 | 91 | 86.8% | 86.8% | 50.17% | 41.32x | 25.05x | 120/150 |

- `unfiltered`: 2 hops outgoing, any time, no cap.
- `temporal_only`: the hop-2 edge must be at or after the earliest hop-1 arrival.
- `cap_only`: supernode cap only.
- `redstring`: temporal + supernode cap (what `extract_case.py` does, without the amount-ratio filter).
- `random_budget`: the same number of accounts per seed as `redstring`, drawn at random from the unfiltered neighborhood.

## Reading

- `redstring` reviews 6.3 accounts per case on average, against 7.6 for `unfiltered` (1.2x fewer).
- Recall is 98.2% for `redstring` and 100.0% for `unfiltered`.
- With the same review budget, `random_budget` recovers 86.8%. This is the honest measure of what the filters add.
- Precision is 59.30% (48.84x the base rate) for `redstring`, against 50.24% (41.38x) for `unfiltered`.
- The supernode cap changed no neighborhood in this sample: `cap_only` equals `unfiltered`. Only 15 accounts in the dataset are above the cap, and no seed reaches one as a middle account. All of the gain here comes from the temporal filter. The cap protects against hub blow-up in larger or denser data; this benchmark does not show that.
- The neighborhoods are small: the forward graph in this data is sparse (most senders pay 1 to 2 counterparties).

## Limits

- IBM HI-Small is simulated. Ring structure in real bank data can be different.
- The ground truth is directional (outgoing laundering edges only). Upstream ring members are out of scope for forward expansion.
- `unfiltered` keeps every edge, so its recall is 100% by construction. The comparisons that matter are review cost, and `random_budget` at equal cost.
- "Precision (mean)" averages per seed. "Lift (pooled)" divides total laundering hits by total accounts reviewed, so large neighborhoods count more.
- Precision counts any labelled laundering account, not only members of the seed's own ring.
