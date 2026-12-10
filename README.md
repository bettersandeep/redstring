<p align="center">
  <img src="docs/logo.png" alt="RedString Logo" width="96">
</p>

# RedString

**A local-first Universal Graph Investigator.**
Load a bank ledger, a mobile-money log, a Bitcoin graph, offshore ownership records, or your own CSV.
Then follow the links between accounts to find the rings that flat, one-transaction-at-a-time rules miss.
Zero servers, zero API keys, and no data leaves your machine.

**Try it live:** [redstring-liart.vercel.app](https://redstring-liart.vercel.app) (no login, no API key).

> Built for the [Relate by Neo4j Hackathon ("Context, Connected")](https://relate.devpost.com/).
> Runs on [RelateDB](https://relatedb.ai/) `v1.6.0` in 4 modes: Browser WASM, single-file `.rl`, Markdown Vault, and built-in MCP.
> New to RedString? Read the [User Guide](docs/user-guide.md) or play the [2-minute explainer](docs/how-redstring-works.html).

## What It Does

| Feature | What you get |
|---|---|
| **4 open datasets + your CSV** | One top-bar picker loads IBM AMLworld (banks), PaySim (mobile money), Elliptic (real Bitcoin), ICIJ Offshore Leaks (real shells), or **Load Your Own CSV…**. Each one loads into RelateDB WASM inside the tab. |
| **Universal CSV Column Mapper** | Drop any transaction export. 4 dropdowns (Source, Target, Amount, Timestamp) auto-guess columns such as `nameOrig`, `nameDest`, `amount`, and `step`, and a 3-row preview tags each mapped column. Up to 20,000 rows, parsed in the tab. |
| **Zero-assumption `Explore` tab** | No detector runs until you ask. **01 Search** a name or ID. **02 Find Connection** traces a `SHORTEST 1` path of up to 6 hops between 2 IDs. **03 Pattern Finder** has tunable sliders for **Pass-Through**, **Hubs**, **Cycles**, and **Auto Risk**. Every threshold is a Cypher query parameter. |
| **Walk the graph** | Click a node to open its dossier, then **Expand +1 Hop** to grow the board one ring of neighbors at a time. **Freeze / Cut Node** shows the 1-3 hop blast radius. **Confirm Suspicious** / **Whitelist Benign** write `(:Judgment)` audit nodes and re-score neighbors. |
| **Auto-Walk Ring** | From any selected node, a graph-walking cursor follows the single most suspicious real edge per hop (up to 5), queried live from RelateDB. Every hop shows its named rule scores (forward-in-time, fast dwell + retention, shared device / IP / `[:SAME_AS]` bridge, cycle closure), skips supernodes and whitelisted accounts, and lists the other branches it inspected. Step or play the walk on the board, then **Stamp Walk as (:Judgment)**. |
| **`Merger` (entity resolution)** | Finds fuzzy duplicate names. **Merge (:SAME_AS)** writes a reversible `[:SAME_AS]` edge plus a `(:Judgment)` note and reports the newly bridged 3-hop reach. Real ICIJ example: `BIGLAND ENTERPRISES INC.` = `BIGLAND ENTREPRISES INC.` bridges **+9 nodes**. |
| **`Evasion` (Flat Rules vs Cypher A/B)** | On IBM AMLworld, apply 4 launderer tricks as real Cypher writes (smurf split, extra mule hop, 45-min delay, burner device). On the clean ring every check is **CAUGHT**. Smurfing beats the flat amount threshold and the delay beats the flat velocity rule, so 2 flat rules go **MISSED**, while every graph check stays **CAUGHT**: the pass-through check sums each mule's inflow and outflow inside a 60-minute window, so splits and fan-in do not break it. **Tighten Cypher Rule** patches the 2 flat rules. |
| **`Pipeline` (proactive watchdog)** | `scripts/daily_mule_scan.py` scans a 4.15M-row Parquet file with DuckDB, writes a portable `.rl` case, stamps `(:Judgment)` alerts, and exports a Markdown Vault SAR. `--mode blind` runs the same pipeline with labels held out. Relate MCP serves the case to Claude or Cursor. |
| **Evidence out** | **Film Reel** replays money in time order (off for Elliptic, which has no timestamps, and for ICIJ ownership links). **Cypher X-Ray** (collapsed by default) shows and re-runs the exact query behind every view. **Seal Card** saves an `.svg` case card. **Export SAR** saves a `.md` dossier. |

## The 4 Datasets (Honest Provenance)

| Picker label | Source | Real or simulated | Loaded in the browser | Labels |
|---|---|---|---|---|
| **IBM AMLworld (Banks)** | IBM AMLworld `HI-Small`, 4,150,000-row Parquet. DuckDB keeps one 24h window (1,114,921 rows). | Simulated benchmark. Device, IP subnet, and name-variant links plus a small set of calibration rings (`MULE-*`, `CYCLE-*`, 13 accounts and their `TX-RING-*` transfers) are synthetic and marked `synthetic: true`. The app tags ring accounts **PLANTED CALIBRATION RING** and leaves them out of the labelled-illicit count. | 825 accounts, 855 transfers, 3 devices, 2 IP subnets | `is_laundering_gt` |
| **PaySim (Mobile Money)** | PaySim, 6,362,620-row Parquet. `scripts/slice_open_datasets.py` keeps 220 fraud transfers, their neighbors, normal background traffic, and every real forward 2-hop chain that touches fraud (PaySim has only 6,732 such chains in 6.36M rows, 8 with fraud) plus 150 sampled benign chains. | Simulated from real mobile-money logs. No synthetic overlay added by RedString. | 1,535 wallets and merchants, 1,092 transfers | `isFraud` |
| **Elliptic (Real Bitcoin)** | Elliptic Bitcoin dataset (234,355-edge list + classes). The slice starts from illicit transactions and keeps their 1-hop neighbors. | **100% real** blockchain transactions. Edges are UTXO flows. The edge list has no amounts and no timestamps, so each link counts as 1, and the app turns off time-based signals (fast relay, hop delay, dwell) and the Film Reel. Node names never contain the class. | 339 transactions, 263 flow links (180 labelled illicit) | `class = 1` |
| **ICIJ Offshore (Real Shells)** | [ICIJ Offshore Leaks Database](https://offshoreleaks.icij.org/), Panama and Pandora Papers. | **100% real** public records. | 640 nodes (486 entities, 118 officers, 36 intermediaries), 600 relationships | None (ownership, not a fraud label) |

The PaySim and Elliptic slices are built around labelled fraud on purpose, so labelled nodes are far more common in them than in the full data.
The **"N of M real rows labelled illicit"** line under Pattern Finder results is a sanity check on that slice, not a precision claim.
It counts only dataset rows; planted calibration rows are listed separately and never counted.
Presence in the ICIJ data does not mean wrongdoing.

Real ICIJ duplicates that the **Merger** tab finds:

| Real ICIJ duplicate pair | Officer IDs | 3-hop reach gained on merge |
|---|---|---:|
| `BIGLAND ENTERPRISES INC.` = `BIGLAND ENTREPRISES INC.` | `12175695` = `12175731` | **+9 nodes** |
| `MOSSFON NOMINEES` = `MOSSFON NOMINEES LIMITED` | `12033416` = `12136467` | **+10 nodes** |

## Honest Evaluation

### 1. Blind (unlabeled) run: no confirmation bias

From [`data/cases/blind_digest.md`](data/cases/blind_digest.md), run with `--mode blind` on the 24h window from `2022/09/01 00:00` UTC.
The DuckDB triage and the Cypher risk scorer never read `Is Laundering`.
No synthetic rings are injected.
Labels are joined only after scoring.

- 607,511 non-self transactions in the window. 3,101 accounts passed the pass-through filter. The top 80 became seeds.
- Case file: 682 accounts and 1,200 transactions (seeds + 1-hop neighbors).
- Tiers: **12 HIGH**, 47 MEDIUM, 623 LOW. 12 `PREDICTED_HIGH_RISK` Judgments stamped.

| Selection | Flagged | TP | FP | Precision |
|---|---:|---:|---:|---:|
| HIGH | 12 | 0 | 12 | 0.0% |
| HIGH + MEDIUM | 59 | 0 | 59 | 0.0% |
| Triage seeds only | 80 | 0 | 80 | 0.0% |

> **Candid result:** the blind slice holds **0** labelled laundering accounts (base rate 0.00%, against 0.183% in the full window).
> The triage pool was only **1.06x** the window base rate, so the unlabeled triage did not concentrate laundering on this day.
> Recall cannot be measured inside this slice.
> IBM AMLworld is simulated, and `Amount Paid` is mixed-currency.
> Thresholds were taken as specified and were not tuned on the labels.

### 2. Demo watchdog run (labels plus synthetic calibration rings)

From [`data/cases/daily_digest.md`](data/cases/daily_digest.md).
Account-level scores.
Recall denominator = all 173 ground-truth laundering accounts in this case file.

| Detector | Flagged | TP | FP | Precision | Recall |
|---|---:|---:|---:|---:|---:|
| `rapid_passthrough_chain` | 3 | 3 | 0 | 100.0% | 1.7% |
| `fan_in_smurfing_hub` | 1 | 1 | 0 | 100.0% | 0.6% |
| `time_ordered_cycle` | 4 | 4 | 0 | 100.0% | 2.3% |
| `shared_herder_infra` | 14 | 14 | 0 | 100.0% | 8.1% |
| `ALL (union)` | 14 | 14 | 0 | 100.0% | 8.1% |

> This run includes the synthetic calibration rings (8 of the 14 flagged accounts are planted), so its precision is optimistic.
> Read it as "the detectors fire on known ring shapes", not as field accuracy.
> The blind run above is the honest number.

## RelateDB Modes Used

| Mode | Where | Purpose |
|---|---|---|
| **Browser WASM (in-memory)** | `web/` via `@relate/relate-wasm` | The whole investigator: 4 datasets, CSV import, Explore, Merger, Evasion writes, Freeze, Auto Risk, custom Cypher |
| **Single-file `.rl`** | `data/cases/mule_daily_case.rl`, `paysim_case.rl`, `elliptic_case.rl`, `icij_offshore_case.rl`, `blind_scan_case.rl` | Portable offline case files that one analyst hands to another |
| **Relate Markdown Vault** | `data/cases/sar-vault/` (14 `Account` + 14 `Judgment` notes) | SAR evidence that humans read in Obsidian and Cypher still queries |
| **Built-in MCP** | `relate serve --mcp` | Local AI investigator access over stdio or streamable HTTP (see [`docs/mcp-guide.md`](docs/mcp-guide.md)) |

## Graph Schema

```mermaid
graph LR
    A[Account] -->|SENT amount, ts| A2[Account]
    A -->|USED_DEVICE synthetic| D[Device]
    A -->|LOGGED_IN_FROM synthetic| IP[IPSubnet]
    A -.->|SAME_AS analyst merge| A2
    J[Judgment] -->|DECIDED| A
    O[Officer] -->|OFFICER_OF| E[Entity]
    I[Intermediary] -->|INTERMEDIARY_OF| E
    O -.->|SAME_AS analyst merge| O2[Officer]
```

PaySim, Elliptic, and CSV imports use only `Account` and `SENT`.
`Device` and `IPSubnet` exist only in the IBM AMLworld case.

## Query the Case Files with the `relate` CLI

Install Relate:

```bash
curl -sSfL https://relatedb.ai/install.sh | bash
```

Run from the repo root.
All 5 commands are tested against `relate v1.6.0`.

```bash
# 1. Daily watchdog alerts: (:Judgment) audit nodes and the accounts they flag
relate --read-only -d data/cases/mule_daily_case.rl \
  "MATCH (j:Judgment)-[:DECIDED]->(a:Account) RETURN j.id, j.status, a.id, a.holder_name, a.is_laundering_gt ORDER BY j.id LIMIT 15"

# 2. Evasion-resilient Cypher 25 quantified path: where does money from MULE-HUB1 land in 2 to 5 hops?
relate --read-only -d data/cases/mule_daily_case.rl \
  "MATCH p = (src:Account {id: 'MULE-HUB1'})-[:SENT]->{2,5}(dst:Account) RETURN DISTINCT dst.id AS reached, length(p) AS hops ORDER BY hops"

# 3. Real ICIJ: top offshore intermediaries by shell-entity count
relate --read-only -d data/cases/icij_offshore_case.rl \
  "MATCH (i:Intermediary)-[:INTERMEDIARY_OF]->(e:Entity) RETURN i.name AS intermediary, count(e) AS entities, collect(DISTINCT e.jurisdiction)[0..3] AS jurisdictions ORDER BY entities DESC LIMIT 5"

# 4. Same audit trail, read from the Relate Markdown Vault of SAR files
relate --snapshot-format markdown --markdown-body-properties text -d data/cases/sar-vault \
  "MATCH (j:Judgment)-[:DECIDED]->(a:Account) RETURN j.name, a.name LIMIT 5"

# 5. Serve the case file to Claude Desktop / Cursor over Relate's built-in MCP (read-only, stdio)
relate serve --read-only --database data/cases/mule_daily_case.rl --mcp stdio
```

For streamable HTTP on port 7475, run `scripts/start_mcp.sh` (pass any `.rl` path as the first argument).
Client configs and 5 investigator prompts are in [`docs/mcp-guide.md`](docs/mcp-guide.md).

## One-Command Reproducibility

```bash
# Verify every artifact: 4 mule detectors + audit trail, 3 ICIJ queries,
# Markdown Vault parity with .rl, the blind risk scan, and the seed-to-case extract (14 checks)
python3 scripts/verify_all.py          # expect: ALL CHECKS PASSED (exit 0)

# Run the browser investigator (zero backend, zero API keys)
cd web && npm install && npm run dev   # open http://localhost:5173
npm run check                          # case-bundle, Auto-Walk and Evasion Lab checks (in web/)

# Re-run the proactive daily scan (needs: pip install duckdb)
python3 scripts/daily_mule_scan.py                          # demo mode, 24h window from 2022-09-01 00:00 UTC
python3 scripts/daily_mule_scan.py --date 2022-09-05 --window-hours 72

# Blind mode: labels held out until after scoring, no synthetic rings
python3 scripts/daily_mule_scan.py --mode blind --out-rl data/cases/blind_scan_case.rl \
  --out-digest data/cases/blind_digest.md --out-json data/cases/blind_case.json

# Re-slice PaySim + Elliptic (needs data/raw/paysim_0.parquet and data/raw/elliptic/)
python3 scripts/slice_open_datasets.py
```

Demo mode writes `mule_daily_case.rl`, `daily_digest.md`, the `sar-vault/` Markdown Vault, and the browser bundle `web/public/data/mule_case.json`.
IBM HI-Small covers 2022-09-01 to 2022-09-14.
Use `--window-hours` >= 10 to keep the synthetic calibration rings.

**CI:** [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs on every push and pull request: the web build, `npm run check`, and `scripts/verify_all.py` against the committed case files.
The daily scan is a manual command (above), not a scheduled job, because it needs the raw IBM Parquet file, which is not in the repo.

## Repo Layout

```
data/cases/      mule_daily_case.rl, paysim_case.rl, elliptic_case.rl, icij_offshore_case.rl,
                 blind_scan_case.rl, daily_digest.md, blind_digest.md, sar-vault/
scripts/         daily_mule_scan.py, slice_open_datasets.py, slice_icij_case.py, verify_all.py, start_mcp.sh
web/             React + Vite + @relate/relate-wasm browser investigator
docs/            user-guide.md, how-redstring-works.html, mcp-guide.md, demo-script.md, devpost-submission.md
```

## License

Code: [MIT](LICENSE).
The dataset slices in `data/` and `web/public/data/` keep their own licenses and attribution: see [`DATA_LICENSES.md`](DATA_LICENSES.md).
