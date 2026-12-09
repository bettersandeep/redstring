# RedString

**A local-first graph investigator that catches money-mule rings flat bank rules miss, and pulls hidden offshore ownership out of real ICIJ leaks, with zero servers and zero API keys.**

> Built for the [Relate by Neo4j Hackathon ("Context, Connected")](https://relate.devpost.com/).
> Runs on [RelateDB](https://relatedb.ai/) `v1.6.0`: Browser WASM, single-file `.rl`, Markdown Vault, and built-in MCP.
> New to RedString? Read the [User Guide](docs/user-guide.md) or play the [2-minute explainer](docs/how-redstring-works.html).

## What Makes RedString Different

| Differentiator | What it does |
|---|---|
| **Proactive Daily Parquet Watchdog** | `scripts/daily_mule_scan.py` scans a 4,150,000-row IBM AMLworld `HI-Small` Parquet file out-of-core with DuckDB, runs 4 bounded Cypher 25 mule detectors, and stamps `(:Judgment)` audit nodes into a portable `.rl` case file. A GitHub Actions cron runs it every day at 02:00 UTC. |
| **Live Evasion Lab (Flat Rules vs. Graph A/B)** | Mutate a flagged ring inside the browser (split into smurf transfers, insert an extra mule hop, add a 45-minute delay, swap to a burner device). A live matrix shows 2 flat bank rules failing while the 4 Cypher 25 graph detectors still catch the ring. |
| **Freeze Blast Radius + Keystone Mules** | Click any flagged account to compute bounded `-[:SENT]->{1,3}` downstream disruption, and rank which single freeze cuts the most laundering flow. |
| **Real ICIJ Entity-Resolution Merger** | Detects real fuzzy-duplicate officers in the ICIJ Offshore Leaks slice. Clicking **Merge** writes a reversible `[:SAME_AS]` edge plus a `(:Judgment)` note and shows the newly bridged nodes. |
| **Zero-Server Browser WASM** | Every query runs client-side in `@relate/relate-wasm`. The Cypher X-Ray drawer shows the exact query, engine `elapsed_ms`, and JSON output. You can also drop your own transaction CSV into the tab. |
| **Relate Markdown Vault SAR** | Each flagged `Account` and `Judgment` is a human-readable `.md` file in `data/cases/sar-vault/`, readable in Obsidian and queryable with Cypher. |
| **Local MCP** | `relate serve --mcp` gives Claude Desktop or Cursor read-only access to a sealed case file. No PII goes to a cloud database. |

## RelateDB Modes Used

| Mode | Where | Purpose |
|---|---|---|
| **Browser WASM (in-memory)** | `web/` via `@relate/relate-wasm` | Interactive workbench: detectors, Evasion Lab writes, `[:SAME_AS]` merges, Freeze Blast Radius, CSV import, custom Cypher |
| **Single-file `.rl`** | `data/cases/mule_daily_case.rl` (728 KB), `data/cases/icij_offshore_case.rl` (344 KB) | Portable, offline case files that one analyst can hand to another |
| **Relate Markdown Vault** | `data/cases/sar-vault/` (14 `Account` + 14 `Judgment` files) | SAR evidence that humans read and Cypher queries |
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

## Data Provenance

**Case 1 - Fintech mules (simulated benchmark + synthetic overlay).**
Transactions come from IBM AMLworld `HI-Small`, a simulated benchmark with ground-truth laundering labels (`is_laundering_gt`).
The default daily run scans the 24h window from `2022/09/01 00:00` UTC: 1,114,921 Parquet rows in window, materialized as 825 accounts and 855 transactions.
Device, IP subnet, and fuzzy-KYC name links, plus a small set of calibration rings, are synthesized deterministically and marked `synthetic: true`.

**Case 2 - Offshore ownership (100% real public data).**
A slice of the official [ICIJ Offshore Leaks Database](https://offshoreleaks.icij.org/) (Dec 2026 release, Panama and Pandora Papers): 640 nodes (486 entities, 118 officers, 36 intermediaries) and 600 relationships.
The slice contains real fuzzy duplicates that RedString surfaces for merging:

| Real ICIJ duplicate pair | Officer IDs | 3-hop reach gained on merge |
|---|---|---:|
| `BIGLAND ENTERPRISES INC.` <-> `BIGLAND ENTREPRISES INC.` | `12175695` <-> `12175731` | **+9 nodes** |
| `MOSSFON NOMINEES` <-> `MOSSFON NOMINEES LIMITED` | `12033416` <-> `12136467` | **+10 nodes** |

Presence in the ICIJ data does not mean wrongdoing.

## Honest Benchmark

From [`data/cases/daily_digest.md`](data/cases/daily_digest.md).
Account-level scores.
Recall denominator = all 173 ground-truth laundering accounts loaded in this case file.

| Detector | Flagged | TP | FP | Precision | Recall |
|---|---:|---:|---:|---:|---:|
| `rapid_passthrough_chain` | 3 | 3 | 0 | 100.0% | 1.7% |
| `fan_in_smurfing_hub` | 1 | 1 | 0 | 100.0% | 0.6% |
| `time_ordered_cycle` | 4 | 4 | 0 | 100.0% | 2.3% |
| `shared_herder_infra` | 14 | 14 | 0 | 100.0% | 8.1% |
| `ALL (union)` | 14 | 14 | 0 | 100.0% | 8.1% |

> **Candid note:** Ground truth comes from IBM AMLworld labels plus the synthetic calibration rings, so precision is optimistic and recall is the honest gap.
> The detectors are tuned for high-confidence triage alerts, not full coverage.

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

For streamable HTTP on port 7475, run `scripts/start_mcp.sh`.
Client configs and 5 investigator prompts are in [`docs/mcp-guide.md`](docs/mcp-guide.md).

## One-Command Reproducibility

```bash
# Verify every artifact: 4 mule detectors + audit trail, 3 ICIJ queries, Markdown Vault parity with .rl
python3 scripts/verify_all.py          # expect: ALL CHECKS PASSED (exit 0)

# Run the browser workbench (zero backend, zero API keys)
cd web && npm install && npm run dev   # open http://localhost:5173

# Re-run the proactive daily scan (needs: pip install duckdb)
python3 scripts/daily_mule_scan.py                          # default 24h window from 2022-09-01 00:00 UTC
python3 scripts/daily_mule_scan.py --date 2022-09-05 --window-hours 72
```

The scanner writes `mule_daily_case.rl`, `daily_digest.md`, the `sar-vault/` Markdown Vault, and the browser bundle `web/public/data/mule_case.json`.
IBM HI-Small covers 2022-09-01 to 2022-09-14.
Use `--window-hours` >= 10 to keep the synthetic calibration rings.

**Daily cron:** [`.github/workflows/daily-mule-scan.yml`](.github/workflows/daily-mule-scan.yml) runs every day at 02:00 UTC (07:30 IST), installs Relate, runs the scanner, and uploads the dated `.rl` case file and digest as build artifacts.
It also supports manual `workflow_dispatch` with a custom Parquet path.

## Repo Layout

```
data/cases/      mule_daily_case.rl, icij_offshore_case.rl, daily_digest.md, sar-vault/
scripts/         daily_mule_scan.py, slice_icij_case.py, verify_all.py, start_mcp.sh
web/             React + Vite + @relate/relate-wasm browser workbench
docs/            user-guide.md, how-redstring-works.html, mcp-guide.md, demo-script.md, devpost-submission.md
```
