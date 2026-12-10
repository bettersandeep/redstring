# Devpost submission (ready to paste)

Deadline: December 11, 2026, 6:00 PM PST.
Replace `<VIDEO_URL>` before you submit.
Every number below comes from a file in the repo; the source is named next to it.

## Project name

RedString

## Tagline

Follow the money across hops that flat bank rules never see, then hand the same Relate case file to an AI agent.

## The problem (one line)

A fraud analyst gets a victim report, but the money already moved through several accounts in minutes, each one normal on its own, and the bank's flat rules score one transaction at a time.

## What it does

RedString is a financial-crime investigation desk built on Relate, Neo4j's embedded graph database.
It runs in a browser tab with no server and no API key.

1. **Load** a ledger in the browser (Relate WASM).
2. **Catch what flat rules miss.**
   In the Evasion A/B, the launderer splits, delays, adds a hop and swaps a device: 2 flat bank rules go MISSED, 3 graph checks stay CAUGHT (the fourth, a cycle check, is N/A on this loop-free ring).
   The ring is planted calibration data, and the app says so (`web/src/walk.check.ts`).
3. **Walk and merge** the ring in Cypher.
   Auto-Walk follows the most suspicious real edge, one query per hop, to the cash-out.
   A reversible `[:SAME_AS]` edge joins two spellings of one party.
4. **Hand off** the case file to an AI agent over Relate MCP.
   In a recorded session, Claude read the analyst's judgments, cited paths, disputed the analyst's merge ("`DEV-HERDER-01` supports common control, but not that these are one person"), and stamped its own `(:Judgment {actor: 'agent:claude'})` with 11 cited node ids.
   The analyst then opens that case in the browser (`docs/mcp-session.md`).

At full scale, the entire ICIJ Offshore Leaks database sits in one Relate file, and RedString finds spelling bridges between networks that ICIJ never linked.

## Headline numbers

- **Full ICIJ Offshore Leaks in one Relate file:** 2,016,521 nodes, 3,339,264 relationships, 160 MB, built by `relate import` in 11.4 s (`data/findings/spelling-bridges.md`).
- **749 strong-evidence spelling bridges** between separate connected components; **498** cross leaks (for example Panama Papers to Pandora Papers).
- **Hand check of 50 random strong bridges:** 46 likely the same party, 4 unclear, **0 likely different**.
- Honest limits: most strong bridges are unlinked duplicate records of one party across leaks; the weak tier (120,717) is mostly name collisions; big reach gains come from registered-agent hubs.
- **Reactive benchmark** (150 seeds, IBM HI-Small, simulated): 98.2% recall vs 86.8% for random accounts at the same review budget; 59.3% precision vs 50.2% for the unfiltered 2-hop neighbourhood (`data/cases/reactive_benchmark.md`).
- **Blind detection, reported as is:** v1 flagged 0 of 12 correctly (`data/cases/blind_digest.md`).
  A pre-registered v2 did not beat v1: 2.00% precision (95% CI 0.92-4.29%) vs 3.67% (2.06-6.45%) (`data/cases/blind_triage_v2.md`).
  So RedString is the investigation desk after detection, not a detector.
- **Hybrid search** (10 ICIJ queries, precision at 5): 0.46 vector + full-text vs 0.36 vector only vs 0.28 full-text only (`data/findings/hybrid-search-eval.md`).
- **Extension parity:** `relate run redstring walk` matches the browser on 75/75 seeds (`relate-extension/redstring/README.md`).

## How it uses Relate

| Mode | What it does in RedString |
|---|---|
| Browser WASM, in-memory | The whole investigator, CSV imports and opened case files |
| OPFS persistent store in a Web Worker | The analyst's judgments, merges and walk stamps survive a reload, on the device only |
| Single-file `.rl` | Portable case files for the analyst, the CLI and the agent |
| Markdown Vault (directory) | SAR notes humans read and Cypher queries (`data/cases/sar-vault/`) |
| `relate serve --mcp` | The AI agent reads and writes judgments on the same case file |
| `relate import` | Builds the full ICIJ store (2,016,521 nodes) |
| Vector + full-text indexes | One hybrid Cypher (`db.index.vector.queryNodes` + `db.index.fulltext.queryNodes` + graph hops), local `all-MiniLM-L6-v2`, no API key |
| Command extension | `relate run redstring walk / stamp / extract` |

Devpost mode filter: choose **In memory**, **Directory** and **Single file**.

## Built with

Relate v1.6.0 (`@relate/relate-wasm`, `relate` CLI, `relate serve --mcp`, `relate import`, command extensions), Cypher 25, DuckDB, Python, TypeScript, React, Vite, Cytoscape.js, GitHub Actions, Vercel, Claude Code (for the recorded agent sessions over MCP).

## AI tools statement

- AI coding agents were used to write much of the code and documentation, under the author's direction and review.
- The logo was generated with an image model.
- The in-product agent sessions (`docs/mcp-session.md`) used Claude via Claude Code, connected to the Relate MCP server.
- No LLM and no API key is needed to use the product: the browser app, the CLI extension and every script run without one.

## Third-party data and licenses

| Dataset | Real or simulated | License |
|---|---|---|
| ICIJ Offshore Leaks Database | Real public records | ODbL 1.0, contents CC BY-SA 3.0; attribution: ICIJ |
| IBM Transactions for AML (AMLworld) `HI-Small` | Simulated; RedString adds a planted calibration ring and planted devices, flagged `synthetic: true` | CDLA-Sharing-1.0 |
| PaySim | Simulated | CC BY-SA 4.0 |
| all-MiniLM-L6-v2 embedding model (self-hosted, int8 ONNX) | Model | Apache-2.0 |
| Elliptic | Removed (CC BY-NC-ND 4.0 does not allow sharing modified slices) | - |

Full attribution: `DATA_LICENSES.md`.
Code license: MIT.

## Links

- Repo: https://github.com/bettersandeep/redstring
- Live app: https://redstring-liart.vercel.app
- Full ICIJ store (release asset): https://github.com/bettersandeep/redstring/releases/tag/data-icij-full-v1
- Video: `<VIDEO_URL>`

## Pre-submit checklist (official rules)

- [ ] Public GitHub repo with the `relate` topic (and the recommended `relate-neo4j-hackathon` topic).
- [ ] Open-source license file present (MIT, `LICENSE`).
- [ ] README has setup instructions and the template headings "How it uses Relate" (mode, why this mode, what the graph models) and "Where the data lives".
- [ ] Persistent store judges can inspect: committed `.rl` files and `data/cases/sar-vault/`.
- [ ] Demo video of at most 2 minutes, public, no login (`docs/demo-script.md` runs 1:55).
- [ ] Live link works with no login and no API key.
- [ ] Statement of Relate capabilities, third-party tools and AI tools (sections above).
- [ ] Third-party data licenses respected and attributed (`DATA_LICENSES.md`).
- [ ] Relate modes selected on Devpost: In memory, Directory, Single file.
- [ ] Repo homepage set to the live URL.
- [ ] CI badge green on `main`.
- [ ] Submit only after Sandeep says so.
