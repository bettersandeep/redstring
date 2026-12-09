# Devpost Submission (ready to paste)

Deadline: December 11, 2026, 6:00 PM PST.
Replace `<REPO_URL>`, `<LIVE_URL>`, and `<VIDEO_URL>` before you submit.

## Project Name

RedString

## Tagline

Catch the money-mule rings that flat bank rules miss, and uncover hidden offshore ownership in real ICIJ leaks, fully local on RelateDB.

## Inspiration

Mule accounts move fraud money in minutes.
Bank monitoring mostly scores one transaction at a time, so a ring that splits amounts, adds a hop, or waits 45 minutes slips through.
Investigators also lose time because one person shows up under three spellings.
We wanted a tool that looks at the shape of the money, keeps sensitive case data on the analyst's machine, and runs every day without a human starting it.

## What it does

- **Proactive Daily Watchdog:** Scans a 4,150,000-row IBM AMLworld `HI-Small` Parquet file with DuckDB, loads the 24h window into a single-file Relate `.rl` case, runs 4 bounded Cypher 25 mule detectors, and stamps `(:Judgment)` audit nodes. A GitHub Actions cron runs it every day. The default run flags 14 accounts.
- **Live Evasion Lab:** Mutate a flagged ring in the browser (smurf split, extra mule hop, 45-minute delay, burner device). A live matrix shows 2 flat bank rules failing while Cypher 25 quantified path patterns (`-[:SENT]->{2,5}`) still catch the ring.
- **Freeze Blast Radius + Keystone Mules:** Bounded 1 to 3 hop disruption analysis before a freeze, and a ranking of which freeze cuts the most laundering flow.
- **Real ICIJ Entity-Resolution Merger:** On a 640-node slice of the real ICIJ Offshore Leaks data, RedString finds real spelling duplicates. Merging `BIGLAND ENTERPRISES INC.` <-> `BIGLAND ENTREPRISES INC.` bridges +9 nodes, and `MOSSFON NOMINEES` <-> `MOSSFON NOMINEES LIMITED` bridges +10. Every merge is a reversible `[:SAME_AS]` edge with a `(:Judgment)` note.
- **Markdown Vault SAR:** Every flagged account and judgment is a readable `.md` file that Relate still queries as a graph.
- **Local MCP:** `relate serve --mcp` lets Claude Desktop or Cursor investigate the case read-only, with a 5-prompt investigator pack.
- **Honest benchmark:** 100% precision on 14 flagged accounts, 8.1% recall against 173 ground-truth laundering accounts. We show the recall gap openly.

## How we built it

- **RelateDB `v1.6.0`** in three storage modes plus MCP: `@relate/relate-wasm` in the browser, single-file `.rl` case stores, a Markdown Vault, and `relate serve --mcp`.
- **Cypher 25** for all detection: quantified path patterns, time-ordered cycles, fan-in hubs, shared device/IP infrastructure, and bounded blast-radius queries.
- **DuckDB** for out-of-core Parquet scanning (4.15M rows in under half a second) and for slicing the 600 MB ICIJ CSVs.
- **React + Vite + TypeScript + Cytoscape.js** for the zero-server workbench, including a drag-and-drop CSV importer.
- **Python** pipeline (`daily_mule_scan.py`, `slice_icij_case.py`, `verify_all.py`) and a **GitHub Actions** daily cron.

## Challenges we ran into

- Keeping multi-hop queries bounded so a busy account with hundreds of transfers does not blow up path counts. Bounded quantifiers kept the blast radius query around 2 ms.
- Making the A/B comparison fair: every Evasion Lab mutation is a real Cypher write, and both flat rules and graph detectors re-run on the same graph state.
- Being honest about data. IBM AMLworld is simulated, so we mark every synthetic link `synthetic: true` and report recall, not just precision.
- Keeping the `.rl` file and the Markdown Vault in sync. `verify_all.py` checks that both return identical `Judgment -> Account` links.

## Accomplishments that we're proud of

- The whole investigation runs locally: zero servers, zero API keys, zero uploaded PII.
- The same case is usable four ways: browser, CLI, Markdown files, and an AI agent over MCP.
- Real entity-resolution wins on real ICIJ data, not only on synthetic examples.
- `python3 scripts/verify_all.py` passes 10/10 checks across both `.rl` files and the vault.

## What we learned

- Graph patterns survive evasion tactics that break per-transaction rules.
- A single-file database makes a case file portable in a way a server database cannot.
- Storing analyst decisions as `(:Judgment)` nodes next to the evidence gives a free audit trail.

## What's next for RedString

- Learned scoring on top of the Cypher detectors to raise recall.
- Ingest real bank transaction exports through the CSV importer and the daily cron.
- Shared vaults so several analysts can review the same case.

## Relate Modes Used

- [x] In-memory (Browser WASM, `@relate/relate-wasm`)
- [x] Single-file `.rl` (`data/cases/mule_daily_case.rl`, `data/cases/icij_offshore_case.rl`)
- [x] Directory / Markdown Vault (`data/cases/sar-vault/`)
- [x] Built-in MCP (`relate serve --mcp`)

## Built With

`relatedb`, `relate`, `relate-wasm`, `cypher`, `webassembly`, `duckdb`, `parquet`, `python`, `typescript`, `react`, `vite`, `cytoscape`, `mcp`, `github-actions`, `icij-offshore-leaks`

## Links

- Repo: `<REPO_URL>`
- Live demo (no login, no API key): `<LIVE_URL>`
- Video: `<VIDEO_URL>`

## Pre-Submit Checklist

- [ ] GitHub repo is public and has the **`relate`** topic (Repo > About > gear icon > Topics). This is mandatory.
- [ ] Relate modes declared on Devpost (In-memory, Single-file `.rl`, Markdown Vault, MCP).
- [ ] Live demo URL opens with zero login and zero API keys, and Case 1 and Case 2 both load.
- [ ] Demo video is 3:00 or shorter, public or unlisted on YouTube, and linked.
- [ ] `python3 scripts/verify_all.py` prints `ALL CHECKS PASSED` on a clean clone.
- [ ] `cd web && npm install && npm run build` succeeds on a clean clone.
- [ ] README numbers match `data/cases/daily_digest.md`.
- [ ] No `*.auth-token` files committed.
- [ ] Data provenance stated: IBM AMLworld is simulated with a synthetic overlay, ICIJ is real public data.
- [ ] All Devpost fields above pasted, with screenshots of the Evasion Lab matrix, the ICIJ merge, and the terminal `verify_all.py` output.
