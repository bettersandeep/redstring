# Devpost Submission (ready to paste)

Deadline: December 11, 2026, 6:00 PM PST.
Replace https://github.com/bettersandeep/redstring, https://redstring-liart.vercel.app, and `<VIDEO_URL>` before you submit.

## Project Name

RedString

## Tagline

A local-first universal graph investigator: load bank, mobile-money, Bitcoin, offshore, or your own CSV data, and follow the links that flat rules miss, fully on RelateDB.

## Inspiration

Mule accounts move fraud money in minutes.
Bank monitoring mostly scores one transaction at a time, so a ring that splits amounts, adds a hop, or waits 45 minutes slips through.
Investigators also lose time because one person shows up under three spellings.
Most tools also decide for you what "suspicious" means.
We wanted an investigator that makes no assumptions, works on any transaction data, keeps sensitive case data on the analyst's machine, and is honest about how well it does.

## What it does

- **4 open datasets, one picker:** IBM AMLworld (banks, 4.15M-row Parquet), PaySim (mobile money, 6.36M-row Parquet), Elliptic (100% real Bitcoin graph), and ICIJ Offshore Leaks (100% real shell companies). Each loads into RelateDB WASM in the browser tab.
- **Universal CSV Column Mapper:** Drop any transaction export. 4 dropdowns (Source, Target, Amount, Timestamp) auto-guess headers such as `nameOrig`, `nameDest`, and `step`, with a 3-row tagged preview. Up to 20,000 rows, never uploaded.
- **Zero-assumption Explore tab:** The board starts empty. Search a name or ID, trace a `SHORTEST 1` path of up to 6 hops between 2 IDs, or run the Pattern Finder (Pass-Through, Hubs, Cycles, Auto Risk) with sliders that are live Cypher parameters. Click any node, then **Expand +1 Hop** to walk outward.
- **Analyst loop:** **Freeze / Cut Node** shows the 1-3 hop blast radius. **Confirm Suspicious** / **Whitelist Benign** write `(:Judgment)` audit nodes and re-score neighbors with 2-hop propagation.
- **Merger (entity resolution):** Real ICIJ duplicates. Merging `BIGLAND ENTERPRISES INC.` = `BIGLAND ENTREPRISES INC.` bridges +9 nodes and turns "no connection" into a 1-hop path. Every merge is a reversible `[:SAME_AS]` edge with a `(:Judgment)` note.
- **Evasion Lab (Flat Rules vs Cypher A/B):** 4 launderer tricks run as real Cypher writes against the planted calibration ring. On the clean ring every check is CAUGHT. After the tricks, 2 flat bank rules go MISSED while every graph check still catches the ring, because the pass-through check sums each mule's inflow and outflow inside the window. One click patches the 2 flat rules.
- **Pipeline:** A DuckDB scan command writes a portable `.rl` case, stamps `(:Judgment)` alerts, and exports a Markdown Vault SAR. `--mode blind` holds labels out until after scoring.
- **Evidence:** Film Reel time replay (not on Elliptic, which has no timestamps), Cypher X-Ray (exact query + `elapsed_ms`, editable), Seal Card (`.svg`), Export SAR (`.md`), and local MCP for Claude Desktop or Cursor.

## Honest evaluation

- **Blind run (no confirmation bias):** On the 24h window from 2022-09-01, the triage and the Cypher scorer never read the laundering labels, and no synthetic rings are injected. Result: 12 HIGH, 47 MEDIUM, 623 LOW across 682 accounts. **0 of 12 HIGH flags** were labelled laundering. The slice held 0 labelled positives, and the triage pool was only 1.06x the window base rate (0.183%). We publish this as is.
- **Demo watchdog run:** 14 flagged accounts, 100% precision, 8.1% recall against 173 labelled accounts. 8 of the 14 are planted calibration-ring accounts, so precision is optimistic.
- **Provenance:** IBM AMLworld and PaySim are simulated benchmarks. Elliptic and ICIJ are real. Synthetic IBM device/IP links and the 13 planted calibration accounts (`MULE-*`, `CYCLE-*`) with their transfers are marked `synthetic: true`; the app tags them **PLANTED CALIBRATION RING** and leaves them out of the "N of M real rows labelled illicit" line. Elliptic has no timestamps, so no time-based signal runs on it. The PaySim and Elliptic slices are built around labelled fraud, so that line is a sanity check, not a precision claim.

## How we built it

- **RelateDB `v1.6.0`** in all 4 modes: `@relate/relate-wasm` in the browser, single-file `.rl` case stores, a Markdown Vault, and `relate serve --mcp`.
- **Cypher 25** for everything: `SHORTEST 1` path finding, quantified path patterns, parameterized pass-through / hub / cycle finders, label-free risk signals, `[:SAME_AS]` merges, and bounded blast-radius queries.
- **DuckDB** for out-of-core Parquet and CSV slicing (IBM 4.15M rows in under half a second, PaySim 6.36M rows, Elliptic edge list, ICIJ CSVs).
- **React + Vite + TypeScript + Cytoscape.js** for the zero-server investigator, with an RFC 4180 CSV parser and the column mapper.
- **Python** pipeline (`daily_mule_scan.py`, `slice_open_datasets.py`, `slice_icij_case.py`, `verify_all.py`) and a **GitHub Actions** CI job that runs the build, the checks, and `verify_all.py` on every push.

## Challenges we ran into

- Making one UI work on 4 very different graphs: money flow, Bitcoin UTXO flow with no amounts, and ownership links with no money at all.
- Keeping multi-hop queries bounded so a busy hub does not blow up path counts. Quantifier bounds cannot be parameters, so the cycle slider is clamped to an integer literal.
- Being honest about data. Our blind run found nothing on its day, and we report that instead of tuning thresholds on the labels.
- Keeping the `.rl` file and the Markdown Vault in sync. `verify_all.py` checks that both return identical `Judgment -> Account` links.

## Accomplishments that we're proud of

- The whole investigation runs locally: zero servers, zero API keys, zero uploaded PII.
- Any transaction CSV becomes a graph in a few clicks.
- Real entity-resolution wins on real ICIJ data.
- The same case works 4 ways: browser, CLI, Markdown files, and an AI agent over MCP.
- `python3 scripts/verify_all.py` passes 14/14 checks across the mule case, the ICIJ case, the Markdown Vault, the blind scan, and the extracted case.

## What we learned

- Graph patterns survive evasion tactics that break per-transaction rules.
- Letting the analyst set every threshold beats shipping fixed detectors.
- A blind evaluation is humbling and necessary.
- Storing analyst decisions as `(:Judgment)` nodes next to the evidence gives a free audit trail.

## What's next for RedString

- Better blind triage, so the candidate pool concentrates more laundering than the base rate.
- Learned scoring on top of the Cypher signals, evaluated blind.
- Shared vaults so several analysts can review the same case.

## Relate Modes Used

- [x] In-memory (Browser WASM, `@relate/relate-wasm`)
- [x] Single-file `.rl` (`mule_daily_case.rl`, `paysim_case.rl`, `elliptic_case.rl`, `icij_offshore_case.rl`, `blind_scan_case.rl`)
- [x] Directory / Markdown Vault (`data/cases/sar-vault/`)
- [x] Built-in MCP (`relate serve --mcp`)

## Built With

`relatedb`, `relate`, `relate-wasm`, `cypher`, `webassembly`, `duckdb`, `parquet`, `python`, `typescript`, `react`, `vite`, `cytoscape`, `mcp`, `github-actions`, `icij-offshore-leaks`, `elliptic`, `paysim`, `ibm-amlworld`

## Links

- Repo: https://github.com/bettersandeep/redstring
- Live demo (no login, no API key): https://redstring-liart.vercel.app
- Video: `<VIDEO_URL>`

## Pre-Submit Checklist

- [ ] GitHub repo is public and has the **`relate`** topic (Repo > About > gear icon > Topics). This is mandatory.
- [ ] Relate modes declared on Devpost (In-memory, Single-file `.rl`, Markdown Vault, MCP).
- [ ] Live demo URL opens with zero login and zero API keys, and all 4 datasets plus **Use Sample CSV** load.
- [ ] Demo video is 3:00 or shorter, public or unlisted on YouTube, and linked.
- [ ] `python3 scripts/verify_all.py` prints `ALL CHECKS PASSED` on a clean clone.
- [ ] `cd web && npm install && npm run build` succeeds on a clean clone.
- [ ] README numbers match `data/cases/daily_digest.md` and `data/cases/blind_digest.md`.
- [ ] No `*.auth-token` files committed.
- [ ] Data provenance stated: IBM AMLworld and PaySim are simulated, Elliptic and ICIJ are real.
- [ ] All Devpost fields above pasted, with screenshots of the Explore Pattern Finder, the Evasion matrix, the ICIJ merge, and the terminal `verify_all.py` output.
