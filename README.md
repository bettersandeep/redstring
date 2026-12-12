<p align="center">
  <img src="docs/logo.png" alt="RedString logo" width="96">
</p>

# RedString: Mule Ring Investigator

**Police hand a bank a list of reported mule accounts. RedString finds the rest of the ring, in the browser, on Relate. No server, and no case data sent to a cloud API.**

[![CI](https://github.com/bettersandeep/redstring/actions/workflows/ci.yml/badge.svg)](https://github.com/bettersandeep/redstring/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-black.svg)](LICENSE)

**Try it now:** [redstring-liart.vercel.app](https://redstring-liart.vercel.app), then click **Who paid the reported accounts** or **Why flat rules miss it**.
No login, no server, no API key: Relate WASM, local ONNX embeddings, and a local or self-hosted model in the **Agent** tab keep every byte of case data on your machine.

![199,361 synthetic payments in Relate WASM: Convicted Exposure stamps 2,777 accounts that dealt with reported members as SUSPECTED; the top one dealt with 182](docs/payments-exposure.png)

*Recorded on the live app. Synthetic payments from `scripts/make_demo_payments.py` (made-up ids). The CLI on `data/cases/demo_payments.rl` returns the same 2,777.*

RedString is a financial-crime investigation desk built on [Relate](https://relatedb.ai/) (Neo4j's embedded graph database, v1.6.0).
An analyst starts from reported accounts, follows the money in Cypher, and stamps judgments into one Relate case file.
An AI agent works on that same file, in the browser tab or over Relate's MCP server, reads the analyst's judgments, disagrees where the evidence is thin, and stamps its own, citing the node ids it used.

Built for the [Relate by Neo4j Hackathon ("Context, Connected")](https://relate.devpost.com/).

## For judges: what to try, and where each criterion is met

**In the browser, 3 minutes, nothing to install** ([live app](https://redstring-liart.vercel.app)):

1. **Who paid the reported accounts.** 199,361 transfers load into Relate in the tab (about 8 s). Convicted Exposure lists who dealt with 2 or more reported members, then stamps all 2,777 as `SUSPECTED` judgments that cite the reported ids.
2. **Why flat rules miss it.** Two attacks (split the transfer, wait 45 minutes) beat the flat bank rules on a planted ring; the graph checks still catch it, and Auto-Walk follows the money hop by hop to the cash-out.
3. **The agent.** Agent tab: connect a local model (setup below), or pick **Open Real Agent Session (Claude over MCP)** in the dataset menu to see a recorded run where the agent disputes the analyst's merge, citing 11 nodes.
4. **Real data.** **Real data: join two islands** joins one company filed in the Panama Papers and the Pandora Papers, in a graph of 2,016,521 ICIJ nodes.

**On the command line, same file, same answer** (Relate CLI 1.6.0, Python 3.9+):

```bash
git clone https://github.com/bettersandeep/redstring && cd redstring
relate extension install redstring --from relate-extension/redstring
cp -R data/cases/demo_payments.rl /tmp/pay.rl     # --stamp writes, so work on a copy
relate run redstring exposure --min-convicted 2 --min-transfers 3 --stamp -d /tmp/pay.rl   # stamped 2777
relate run redstring walk --seed vpa:f548ed6001f02017 -d /tmp/pay.rl
relate serve --database /tmp/pay.rl --mcp stdio   # the same file for any MCP agent
python3 scripts/verify_all.py                     # 26 checks over every committed case file
```

| Criterion | Where to see it |
|---|---|
| **Relate and connected context** | One `.rl` file opened by four Relate surfaces: WASM in the browser, the CLI, a `relate run redstring` extension, and `relate serve --mcp`. The finders are multi-hop Cypher (pass-through chains, quantified path patterns, forward-in-time walks). Judgments and `[:SAME_AS]` merges are graph nodes and edges, so human and agent share one memory. The Exposure Cypher is the same in the browser, the extension and the agent skill, and `web/src/exposure.check.ts` fails if the copies drift. |
| **Functionality and completeness** | Load your own CSV of any size, search (full-text, fuzzy, vector), five pattern finders, Auto-Walk, freeze impact, reversible merges, Export Case / Open Case, SAR export, a local agent with the three MCP tools, and the same rules in the CLI extension (parity 100/100). |
| **Usefulness** | For a fraud or AML analyst at a bank or fintech. Reported accounts arrive as a list; the ring is in the links between them. Case data is PII and SAR material, so the agent runs on a local or self-hosted model and nothing leaves the machine. |
| **Creativity** | Judgments as cited graph memory that a human and an agent both write and dispute. An Evasion Lab that attacks your own rules with real Cypher writes. A graph database and an agent loop that run entirely in a browser tab. |
| **Documentation and reproducibility** | [Reproduce](#reproduce) lists one command per artifact; CI runs the build, the checks and `verify_all.py`. Datasets are labelled real or simulated in [Data provenance](#data-provenance), and [Honest limits](#honest-limits) says what did not work. |

## The story

- **Reported accounts to the rest of the ring.** Convicted Exposure, Auto-Walk and the pattern finders turn a list of reported accounts into the accounts that moved their money.
- **Why a graph.** A launderer who splits, delays and adds hops beats flat bank rules; the multi-hop graph checks still catch the ring, and graph expansion from a seed reaches 98.2% recall at the same review budget (86.8% for random picks).
- **Human and agent on one case file.** The agent gets the same three tools as the Relate MCP server, runs Cypher on the case, cites node ids for every claim, and stamps a `(:Judgment)` next to the analyst's. In a recorded session it disputed the analyst's merge.
- **One file, every Relate surface.** The same case opens in the browser (WASM + OPFS), the Relate CLI, the `relate run redstring` extension (100/100 parity with the browser) and `relate serve --mcp`.
- **Proof of scale on real data.** All 2,016,521 nodes of ICIJ Offshore Leaks fit in one 160 MB Relate file. RedString finds 749 strong spelling bridges between networks that ICIJ never linked; a hand check of 50 found 46 likely the same party and 0 different.

Every number below links to the file that produced it.

## 1. Real data at full scale: Spelling Bridges in the ICIJ Offshore Leaks

Source: [`data/findings/spelling-bridges.md`](data/findings/spelling-bridges.md) (method and results), [`spelling-bridges.json`](data/findings/spelling-bridges.json) and the hand judgments in [`spelling-bridges-judgments.csv`](data/findings/spelling-bridges-judgments.csv).

- The whole Offshore Leaks graph (2,016,521 nodes, 3,339,264 relationships) loads into one Relate file with `relate import` in 11.4 s (160 MB).
- It falls apart into 33,426 connected components.
- The same name rules as the in-app Merger find 130,133 candidate pairs that sit in **different** components: networks that even ICIJ's own resolution edges (`SAME_NAME_AS`, `SIMILAR`, `SAME_AS` and others) leave apart.
- **749** of them have strong evidence (shared address, shared linked name or same incorporation date); **498** of those cross leaks, for example Panama Papers to Pandora Papers.
- A hand check of 50 random strong bridges against the raw ICIJ rows: **46 likely the same party, 4 unclear, 0 likely different**.

Example: `QUANTOCK LIMITED` (Panama Papers, node `10076801`) and `QUANTOCK LIMITED` (Pandora Papers, node `240024102`) share an incorporation date (1997-07-04), a jurisdiction and a linked person's name.
No path joins them in the full graph.
One `[:SAME_AS]` edge makes the path 1 hop and raises the 3-hop reach of the Panama record from 1,824 to 13,789 nodes (queries below).

Honest limits, from the same file:

- A bridge is a lead, not a resolved identity.
- Most strong bridges are one company or person recorded twice, in two leaks, without an ICIJ link: unlinked duplicate records, not hidden conspiracies.
- The weak tier (120,717 bridges) is mostly name collisions; its precision was not measured, and an informal look found mostly different companies.
- Big reach gains come from hubs such as registered-agent addresses, so reach counts nodes, not distinct parties.

## 2. Human and agent on one case file

### Live, in your browser (local or self-hosted model, no cloud egress)

Financial-crime cases carry PII and SAR notes that cannot leave an institution's network without legal clearance.
Open the **Agent** tab and connect any local or self-hosted OpenAI-compatible server (Ollama at `http://localhost:11434/v1`, LM Studio, or an internal vLLM gateway; no cloud API key).
The local model gets the same three tools as the Relate MCP server, `get_schema`, `read_cypher` and `write_cypher`, and the same [`redstring-investigator`](skills/redstring-investigator/SKILL.md) skill.
Its Cypher runs on the case loaded in the tab:

- `read_cypher` runs under Relate's read access mode (`execute(..., { readOnly: true })`), so the engine itself refuses a write.
- Every node id a query returns lights up on the board while the agent works.
- A judgment it stamps with `write_cypher` lands in the same OPFS workspace as yours, survives a reload, and shows with an **AGENT** tag and clickable cites.

Tool execution is checked in CI against a real Relate engine ([`web/src/agent.check.ts`](web/src/agent.check.ts)).

**Run it yourself.**
Provider: [Ollama](https://ollama.com) or any OpenAI-compatible server.
Model: `qwen3:14b` (about 9 GB; tested on a 24 GB Mac, 2 to 3 minutes per question).
No API key.

```bash
ollama pull qwen3:14b
# Quit the Ollama app first, so this server can use port 11434.
OLLAMA_ORIGINS="https://redstring-liart.vercel.app" ollama serve
```

Then open the **Agent** tab, keep the endpoint `http://localhost:11434/v1`, click **Connect**, and pick a suggested question.
On **IBM AMLworld (Banks)**, "Follow the money out of MULE-HUB1" traced `MULE-HUB1 → MULE-L2A → MULE-L3 → MULE-CASH` and stamped a cited judgment in 2 of 2 test runs.
`qwen3:8b` also runs the tools but made up a hop in our test; on the QUANTOCK question both local models stopped after one query and missed the name, date and shared-officer evidence.
No local model? **Open Real Agent Session (Claude over MCP)** in the dataset picker shows a recorded run.

### Over MCP, recorded

Source: [`docs/mcp-session.md`](docs/mcp-session.md), two complete, unedited Claude Code sessions recorded on 2026-12-10, and the resulting case file [`data/cases/agent_roundtrip_case.json`](data/cases/agent_roundtrip_case.json).
The agent's only tools were the Relate MCP tools (`get_schema`, `read_cypher`, `write_cypher`) and the [`redstring-investigator`](skills/redstring-investigator/SKILL.md) skill: no shell, no files, no web.

The round trip (session B, IBM case):

1. The analyst stamps two judgments with the Relate extension: `CONFIRMED_MULE` on `MULE-HUB1`, and a `[:SAME_AS]` merge of "Rahul Sharma" with "SHARMA, Rahul".
2. Claude connects to `relate serve --mcp stdio` on a writable copy, reads both judgments, and traces the ring to the Crypto-Ramp cash-out.
3. It agrees on the hub, disputes the merge, and stamps `(:Judgment {actor: 'agent:claude'})` with 11 cited node ids.
4. `scripts/rl_to_case.py` turns the store into a case bundle, and the browser shows the agent's judgment next to the analyst's (**Open Real Agent Session (Claude over MCP)**).

Quoted from the transcript:

> **`MULE-HUB1` and every other `MULE-*` account are a planted calibration ring (`synthetic: true`), not real customers.**

> On the merge, `DEV-HERDER-01` supports common control, but not that these are one person. It also covers `MULE-L2A` ("R. Sharma", bank 44), which the merge leaves out.

> The two ENTERPRISES nodes are **already connected** through FIGEST, so merging them with each other connects nothing new. (session A, real ICIJ data, read-only)

Read the result yourself:

```bash
relate --read-only -d data/cases/agent_roundtrip_case.rl \
  "MATCH (j:Judgment)-[:DECIDED]->(t) WHERE j.actor = 'analyst' OR j.actor STARTS WITH 'agent:'
   RETURN j.actor AS actor, j.status AS status, t.id AS target, size(j.cites) AS cites ORDER BY j.created_at"
# 3 rows: analyst CONFIRMED_MULE (7 cites), analyst RESOLVED_DUPLICATE (2), agent:claude CONFIRMED_MULE (11)
```

**Relate extension.** [`relate-extension/redstring`](relate-extension/redstring) puts RedString inside the Relate CLI:

```bash
relate extension install redstring --from relate-extension/redstring
relate run redstring walk --seed MULE-V01 -d case.rl     # Auto-Walk, same rules and scores as the browser
relate run redstring stamp --actor analyst --target MULE-HUB1 --status CONFIRMED_MULE --cite MULE-V01 -d case.rl
relate run redstring extract --seed 800058B80 -d new_case.rl   # warehouse seed to case file
relate run redstring exposure --min-convicted 2 --min-transfers 3 --stamp -d case.rl   # Convicted Exposure, see below
```

`relate-extension/parity.check.ts` walks 25 seeds on each of 4 data sets (IBM, ICIJ, PaySim and a small synthetic payments set with a status column) in both the browser engine and the extension and asserts identical results (100/100).
Run on a copy of `mule_daily_case.rl`, `walk --seed MULE-V01` prints: `MULE-V01 → MULE-HUB1 → MULE-L2A → MULE-L3 → MULE-CASH`, stop `REACHED_CASHOUT_SINK`.

**Convicted Exposure.** Known-bad accounts are the seed: an account labelled illicit, or judged `CONFIRMED_MULE` by an analyst.
The finder lists the accounts that deal with them, at thresholds the analyst sets: distinct convicted counterparties, transfers with them, direction, account kind, a cap on total counterparties that drops payment gateways, and whether failed transfers count.
**Stamp All as Suspected** writes each match as `(:Judgment {actor: 'rule:convicted-exposure', status: 'SUSPECTED'})`, citing the convicted accounts, and clears the rule's older stamps.
On the board, a labelled account has a crimson ring and a stamped suspect an amber dashed ring, wherever it appears.
The same Cypher runs in the browser, in `relate run redstring exposure` and in the skill, so an agent over MCP gets the same list; `web/src/exposure.check.ts` fails if the three copies drift.

**Skill.** [`skills/redstring-investigator/SKILL.md`](skills/redstring-investigator/SKILL.md) teaches any Claude Code agent the case schema, the walk rules, the planted-row rule and the citation rule: every claim cites a queried path of node ids.

## 3. Why a graph

### Graph beats flat rules: the Evasion A/B

In the **Evasion** tab, you play the launderer against a ring on IBM AMLworld.
**The ring is planted calibration data** (`MULE-*` accounts, marked `synthetic: true` and tagged **PLANTED CALIBRATION RING** in the app).
It shows the mechanism, not a detection result.

| State | 2 flat bank rules (amount threshold, velocity) | 3 graph checks (pass-through, smurf hub, quantified path to cash-out) |
|---|---|---|
| Clean ring | CAUGHT | CAUGHT |
| After smurf split + extra mule hop + 45-min delay + burner device | **MISSED** | **CAUGHT** |
| After **Tighten Cypher Rule** | CAUGHT | CAUGHT |

Each attack is a real Cypher write.
A fourth graph check, the circular cycle, reads N/A on this ring, because the ring has no loop.
The pass-through check sums each mule's inflow and outflow inside a 60-minute window, so splits and fan-in do not break it.
Source: assertions in [`web/src/walk.check.ts`](web/src/walk.check.ts) (run by CI); check definitions in [`web/src/relateEngine.ts`](web/src/relateEngine.ts).

### Graph expansion from a seed: the reactive benchmark

Source: [`data/cases/reactive_benchmark.json`](data/cases/reactive_benchmark.json).
150 labelled seeds on the full 14-day IBM HI-Small data (3,577,950 edges), expanded 2 hops without reading labels.

| Comparison | RedString (temporal filter + supernode cap) | Baseline |
|---|---:|---:|
| Recall at equal review budget (6.3 accounts per case) | **98.2%** | 86.8% (random accounts from the same neighbourhood) |
| Precision | **59.3%** | 50.2% (unfiltered 2-hop neighbourhood) |

The supernode cap changed nothing in this sample; all the gain comes from the time-order filter.
IBM AMLworld is simulated.

## Honest limits

### Blind detection

RedString is not a blind detector, and we measured that.

- **v1** ([`data/cases/blind_case.json`](data/cases/blind_case.json), `blind_eval`): labels held out until after scoring, one 24 h window. **0 of 12** HIGH flags were laundering accounts; the slice held 0 positives, and the triage pool was only 1.06x the base rate.
- **v2** ([`data/cases/blind_triage_v2.json`](data/cases/blind_triage_v2.json)): rules pre-registered (the `protocol` and `frozen_lists_sha256` fields) before any label was read, evaluated once. **v2 did not beat v1.**

| Method (primary pool, 3 windows of 72 h) | TP / flagged | Precision (95% Wilson) | Lift over 0.608% base rate |
|---|---:|---:|---:|
| v2 | 6 / 300 | 2.00% (0.92-4.29%) | 3.29x |
| v1 (same windows, same K) | 11 / 300 | 3.67% (2.06-6.45%) | 6.03x |
| Random (all accounts) | 3 / 300 | 1.00% (0.34-2.90%) | 1.65x |
| v2 case neighbourhood (seeds + capped 2-hop) | 40 / 1,393 | 2.87% (2.12-3.89%) | 4.72x |

What it means: simple label-free rules give a few-fold lift at best, while graph expansion around a seed is where RedString is strong.
**RedString is the investigation desk after detection**: an alert, a victim report or a tip gives the seed, and the graph does the rest.

### Hybrid search

On 10 ICIJ queries, precision at 5 is 0.46 for vector + full-text + graph, 0.36 for vector only and 0.28 for full-text only ([`data/findings/hybrid-search-eval.md`](data/findings/hybrid-search-eval.md)).
Ten queries is a small sample: read it as a sanity check, not a benchmark.

## How it uses Relate

| Mode | Where | Why this mode | What it does here |
|---|---|---|---|
| **Browser WASM, in-memory** | `web/` via `@relate/relate-wasm` | Zero install and zero upload: case data never leaves the analyst's machine | Every tab: search, Trace Path, Pattern Finder, Auto-Walk, Merger, Evasion writes, CSV imports and opened case files |
| **Per-statement read access mode** | `db.execute(cypher, params, { readOnly: true })` | An AI agent may read anything but must not change case data by accident | The live agent's `read_cypher`: Relate refuses any write it sends |
| **OPFS persistent store in a worker** | `RelateDb.open('opfs://<store>')` in a dedicated Web Worker | Work must survive a reload without a server | Each built-in dataset keeps its judgments, merges, freezes and walk stamps across reloads; **Clear workspace** resets it |
| **Single-file `.rl`** | `data/cases/*.rl` | One portable file that an analyst, a CLI and an agent can all open | Case files from the pipeline, the extract step, **Export Case** + `scripts/case_to_rl.py`, and the agent round trip |
| **Markdown Vault** | `data/cases/sar-vault/` | SAR evidence that humans read as notes and Cypher still queries | 14 `Account` + 14 `Judgment` notes; `verify_all.py` checks they match the `.rl` |
| **`relate serve --mcp`** | stdio or streamable HTTP (`scripts/start_mcp.sh`) | An agent works on the same graph through a standard protocol, read-only for shared files | The agent sessions in [`docs/mcp-session.md`](docs/mcp-session.md); client config below |
| **`relate import`** | `scripts/spelling_bridges.py` | Bulk-load millions of rows into one file | Builds `icij_full.rl` (2,016,521 nodes) in 11.4 s, published as a [release asset](https://github.com/bettersandeep/redstring/releases/tag/data-icij-full-v1) |
| **Vector + full-text indexes** | `CREATE VECTOR INDEX` + `CREATE FULLTEXT INDEX` in the browser and in `.rl` files | Investigators search by meaning, not exact spelling, and then follow the graph | One hybrid Cypher: `db.index.vector.queryNodes` + `db.index.fulltext.queryNodes` + 1-2 hop context. Local `all-MiniLM-L6-v2`, no API key. On 10 ICIJ queries, P@5 is 0.46 hybrid vs 0.36 vector only vs 0.28 full-text only ([eval](data/findings/hybrid-search-eval.md)) |
| **Command extension** | `relate run redstring ...` | Any Relate user gets the RedString rules without the browser | `walk`, `stamp`, `extract`, `exposure` |

On Devpost the modes map to: In memory (browser), Directory (Markdown Vault), Single file (`.rl`).

## What the graph models

```mermaid
graph LR
    A[Account] -->|SENT amount, ts, currency| A2[Account]
    A -->|USED_DEVICE planted| D[Device]
    A -->|LOGGED_IN_FROM planted| IP[IPSubnet]
    A -.->|SAME_AS analyst or agent merge| A2
    J[Judgment actor, status, note, cites] -->|DECIDED| A
    O[Officer] -->|OFFICER_OF| E[Entity]
    I[Intermediary] -->|INTERMEDIARY_OF| E
    O -.->|SAME_AS spelling twin| O2[Officer]
    J -->|DECIDED| O
```

- **Transaction cases** (IBM AMLworld, PaySim, your CSV): `Account` and `SENT`; `Device` and `IPSubnet` exist only in the IBM case and are planted.
- **Your CSV** needs a source, a target, an amount and a time column (the import guesses them from the header).
  These optional columns, matched by header name, add properties: `holder_from`, `holder_to`, `currency`, `payment_format`, `status` (on `SENT`), `kind_from`, `kind_to` (`Account.kind`), and `illicit_from`, `illicit_to` (`true` sets `Account.is_laundering_gt`).
  The file streams into the tab in batches, so its size is limited only by the tab's memory.
- **Ownership cases** (ICIJ): `Entity`, `Officer`, `Intermediary`; the full ICIJ store also has `Address`, `Other` and 14 relationship types.
- **`(:Judgment)`** is the shared memory of the case: `actor` is `analyst`, `agent:claude` or a pipeline name, and `cites` lists the node ids of the path it rests on.
- **`[:SAME_AS]`** is a reversible merge decision, never a deletion.

## Where the data lives

| What | Where | In Git? |
|---|---|---|
| Browser case bundles | `web/public/data/*.json` | Yes |
| Case files (single-file Relate stores) | `data/cases/*.rl` | Yes |
| SAR Markdown Vault | `data/cases/sar-vault/` | Yes |
| Agent round-trip case | `data/cases/agent_roundtrip_case.rl` and `.json` | Yes |
| Findings and benchmarks | `data/findings/`, `data/cases/*.json` | Yes |
| Full ICIJ store (160 MB) | [Release `data-icij-full-v1`](https://github.com/bettersandeep/redstring/releases/tag/data-icij-full-v1) | No (release asset) |
| Analyst workspace in the live app | Your browser's private file system (OPFS) | Never uploaded |
| Raw source files | `data/raw/` (download links below) | No (gitignored) |

## Data provenance

| Dataset | Real or simulated | In the app | License |
|---|---|---|---|
| IBM AMLworld `HI-Small` | **Simulated** benchmark. RedString adds holder names, devices, IP subnets and a **planted calibration ring** (`MULE-*`, `CYCLE-*`, `TX-RING-*`), flagged `synthetic: true` and tagged in the app | 825 accounts, 855 transfers | CDLA-Sharing-1.0 |
| PaySim | **Simulated** from real mobile-money logs; no overlay added | 1,535 wallets and merchants, 1,092 transfers | CC BY-SA 4.0 |
| ICIJ Offshore Leaks | **Real** public records (presence does not mean wrongdoing) | 640-node case; Bridge Atlas 768 nodes; full store 2,016,521 nodes | ODbL 1.0, contents CC BY-SA 3.0 |
| Synthetic payments (`data/demo/demo_payments.csv`) | **Simulated**: made-up ids from `scripts/make_demo_payments.py` (seed 7, scale 0.1); 1,300 reported members | Load Your Own CSV; `data/cases/demo_payments.rl` | MIT |
| Elliptic | Removed: its license (CC BY-NC-ND 4.0) does not allow sharing modified slices | Not used | - |

Attribution and model and font licenses: [Licenses and attribution](#licenses-and-attribution).
Code: [MIT](LICENSE).

## Try the Cypher

Install Relate (`curl -sSfL https://relatedb.ai/install.sh | bash`) and run from the repo root.
Every query below was run against the committed files with Relate v1.6.0; the comment shows the result.

```bash
# Where does money from the hub land in 2 to 5 hops? (Cypher 25 quantified path; planted ring)
relate --read-only -d data/cases/mule_daily_case.rl \
  "MATCH p = (src:Account {id: 'MULE-HUB1'})-[:SENT]->{2,5}(dst:Account) RETURN DISTINCT dst.id AS reached, length(p) AS hops ORDER BY hops"
# 2 rows: MULE-L3 (2 hops), MULE-CASH (3 hops)

# Which accounts share the hub's device or IP subnet? (planted infrastructure)
relate --read-only -d data/cases/mule_daily_case.rl \
  "MATCH (a:Account {id: 'MULE-HUB1'})-[:USED_DEVICE|LOGGED_IN_FROM]->(x)<-[:USED_DEVICE|LOGGED_IN_FROM]-(b:Account) RETURN x.id AS shared_infra, collect(DISTINCT b.id) AS also_used_by, x.synthetic AS planted"
# 2 rows: 103.21.244.0/24 (5 accounts), DEV-HERDER-01 (MULE-L2A, MULE-L2B)

# Real ICIJ: three officer records named BIGLAND
relate --read-only -d data/cases/icij_offshore_case.rl \
  "MATCH (o:Officer) WHERE o.name STARTS WITH 'BIGLAND' RETURN o.id AS id, o.name AS name ORDER BY id"
# 3 rows: 12175695 ENTERPRISES, 12175731 ENTREPRISES, 12177699 ENTERPRISES

# No path between the two spellings
relate --read-only -d data/cases/icij_offshore_case.rl \
  "MATCH p = SHORTEST 1 (a:Officer {id: '12175695'})-[*1..6]-(b:Officer {id: '12175731'}) RETURN length(p) AS hops"
# 0 rows

# Merge on a copy, then trace again
relate clone data/cases/icij_offshore_case.rl /tmp/icij_copy.rl
relate -d /tmp/icij_copy.rl \
  "MATCH (a:Officer {id: '12175695'}), (b:Officer {id: '12175731'}) CREATE (a)-[:SAME_AS {reason: 'spelling variant'}]->(b) RETURN a.name, b.name"
relate --read-only -d /tmp/icij_copy.rl \
  "MATCH p = SHORTEST 1 (a:Officer {id: '12175695'})-[*1..6]-(b:Officer {id: '12175731'}) RETURN length(p) AS hops"
# 1 row: hops = 1 (3-hop reach of 12175731 goes from 3 to 8 nodes)

# Top intermediaries by entity count
relate --read-only -d data/cases/icij_offshore_case.rl \
  "MATCH (i:Intermediary)-[:INTERMEDIARY_OF]->(e:Entity) RETURN i.name AS intermediary, count(e) AS entities ORDER BY entities DESC LIMIT 5"
# 5 rows, first: HORIZON INVESTMENT SA (91)

# The same audit trail, read from the Markdown Vault
relate --snapshot-format markdown --markdown-body-properties text -d data/cases/sar-vault \
  "MATCH (j:Judgment)-[:DECIDED]->(a:Account) RETURN j.name, a.name LIMIT 5"
# 5 rows

# Serve a case to an agent over MCP (read-only, stdio)
relate serve --read-only --database data/cases/mule_daily_case.rl --mcp stdio
```

### Full ICIJ timings

Download `icij_full.rl` from the [release](https://github.com/bettersandeep/redstring/releases/tag/data-icij-full-v1).
In the full store, ids are integers.
`elapsed_ms` is the engine's own time per statement (`--jsonl --timings`); opening the 160 MB file adds about 7 s of wall time per CLI call.

| Query | Result | elapsed_ms |
|---|---|---:|
| `MATCH (n) RETURN count(n) AS nodes` | 2,016,521 | 0.4 |
| `MATCH ()-[r]->() RETURN count(r) AS rels` | 3,339,264 | 0.4 |
| `MATCH (e:Entity) WHERE e.id IN [10076801, 240024102] RETURN e.id, e.name, e.sourceID` | 2 rows: QUANTOCK LIMITED, Panama Papers and Pandora Papers | 130 |
| `MATCH p = shortestPath((a:Entity {id: 10076801})-[*..12]-(b:Entity {id: 240024102})) RETURN length(p) AS hops` | 0 rows (no path) | 172 |
| `MATCH (a:Entity {id: 10076801})-[*1..3]-(n) WHERE n <> a RETURN count(DISTINCT n) AS reach3` | 1,824 | 151 |
| On a copy: `CREATE (a)-[:SAME_AS]->(b)` for the two QUANTOCK records | 1 row | 140 |
| Same shortest path after the merge | 1 hop | 143 |
| Same 3-hop reach after the merge | 13,789 | 132 |

More timings (an 11-hop shortest path, 3-hop reach of about 99,000 nodes in 168 ms) are in [`spelling-bridges.md` section 6](data/findings/spelling-bridges.md#6-scale-proof-cypher-on-icij_fullrl).

## Architecture

```mermaid
flowchart LR
    W[(Warehouse<br/>Parquet / CSV)] -->|DuckDB triage| X[extract_case.py<br/>relate run redstring extract]
    X --> RL[(Case file<br/>.rl)]
    RL -->|rl_to_case.py| B[Browser<br/>Relate WASM + OPFS]
    B -->|Export Case + case_to_rl.py| RL
    RL -->|relate serve --mcp| AG[AI agent<br/>Claude + skill]
    AG -->|write_cypher: Judgment| RL
    B -->|judgments, SAME_AS| L[Labels back to<br/>the warehouse]
```

SQL triages millions of rows; RedString investigates one small case; the analyst's and the agent's decisions flow back as labels.

## Reproduce

Requirements: Python 3.9+, Node 22, and the Relate CLI v1.6.0 (on PATH, in `~/.local/bin`, or set `RELATE_BIN`). Scripts that read raw data also need `duckdb` (and `pyarrow` for Spelling Bridges).

| Artifact | Command | Raw data needed |
|---|---|---|
| All committed case files (26 checks over 8 artifacts; needs only Python and the Relate CLI) | `python3 scripts/verify_all.py` | None |
| Evasion A/B, Auto-Walk, case bundles, Bridge Atlas | `cd web && npm ci && npm run check` | None |
| Browser app locally | `cd web && npm ci && npm run dev` | None |
| Extension parity (100/100) | `cd web && npx esbuild ../relate-extension/parity.check.ts --bundle --platform=node --format=esm --outfile=/tmp/rs-parity.mjs && node /tmp/rs-parity.mjs` | None |
| Agent sessions | see [`docs/mcp-session.md`](docs/mcp-session.md#reproduce) (needs Claude Code) | None |
| Synthetic payments demo, CSV to `.rl` (88,777 accounts, 199,361 transfers; the browser's "Load Your Own CSV" builds the same graph) | `python3 scripts/make_demo_payments.py` then `python3 scripts/csv_to_rl.py data/demo/demo_payments.csv data/cases/demo_payments.rl` | None |
| Case JSON to `.rl` and back | `python3 scripts/case_to_rl.py web/public/data/mule_case.json case.rl` / `python3 scripts/rl_to_case.py case.rl out.json` | None |
| Spelling Bridges + `icij_full.rl` | `python3 scripts/spelling_bridges.py all --raw data/raw/icij --work ../bigdata` | ICIJ CSVs |
| ICIJ browser case | `python3 scripts/slice_icij_case.py` | ICIJ CSVs |
| Reactive benchmark | `python3 scripts/reactive_benchmark.py` | IBM Parquet |
| Blind v1 | `python3 scripts/daily_mule_scan.py --mode blind --out-rl data/cases/blind_scan_case.rl --out-digest data/cases/blind_digest.md --out-json data/cases/blind_case.json` | IBM Parquet |
| Blind v2 (pre-registered) | `python3 scripts/blind_triage_v2.py --parquet data/raw/ibm_hi_small_0.parquet` | IBM Parquet |
| Demo watchdog case + Markdown Vault | `python3 scripts/daily_mule_scan.py` | IBM Parquet |
| Seed-to-case extract | `python3 scripts/extract_case.py --seed 800058B80` | IBM Parquet |
| PaySim case | `python3 scripts/slice_open_datasets.py` | PaySim Parquet |
| Hybrid search embeddings + eval | `python3 scripts/embed_case.py icij` (also `mule`, `bridge`) / `python3 scripts/eval_hybrid_search.py` | None |
| Hybrid search from the CLI | `python3 scripts/semantic_query.py "nominee directors in the British Virgin Islands" --case data/cases/icij_offshore_case.rl` | None |

Raw data (put it in `data/raw/`):

| Dataset | Source | Expected path |
|---|---|---|
| ICIJ Offshore Leaks | [offshoreleaks.icij.org/pages/database](https://offshoreleaks.icij.org/pages/database) | `data/raw/icij/nodes-*.csv`, `relationships.csv` |
| IBM AMLworld `HI-Small` | [kaggle.com/datasets/ealtman2019/ibm-transactions-for-anti-money-laundering-aml](https://www.kaggle.com/datasets/ealtman2019/ibm-transactions-for-anti-money-laundering-aml) | `data/raw/ibm_hi_small_0.parquet` (download below) |
| PaySim | [kaggle.com/datasets/ealaxi/paysim1](https://www.kaggle.com/datasets/ealaxi/paysim1) | `data/raw/paysim_0.parquet` (download below) |

The two Parquet files are the Hugging Face Parquet conversions of public mirrors of those Kaggle datasets (shard 0 of each; the IBM shard holds the 4,150,000 rows the scripts use).
Their sizes match the files this repo was built from byte for byte.

```bash
mkdir -p data/raw
curl -L -o data/raw/ibm_hi_small_0.parquet \
  https://huggingface.co/api/datasets/eexzzm/IBM-Transactions-for-Anti-Money-Laundering-HI-Small-Trans/parquet/default/train/0.parquet
curl -L -o data/raw/paysim_0.parquet \
  https://huggingface.co/api/datasets/purulalwani/Synthetic-Financial-Datasets-For-Fraud-Detection/parquet/default/train/0.parquet
```

**CI:** [`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs the web build, `npm run check` and `scripts/verify_all.py` on every push and pull request.

## Repo layout

```
web/                React + Vite + Relate WASM browser app
data/cases/         .rl case files, Markdown Vault, benchmark and blind-run JSON
data/findings/      Spelling Bridges and hybrid search write-ups, JSON, hand judgments
scripts/            DuckDB pipeline, extract, benchmarks, case_to_rl / rl_to_case, verify_all
relate-extension/   RedString as a Relate command extension (walk, stamp, extract)
skills/             redstring-investigator agent skill
docs/               recorded agent sessions, explainer, hero GIF, logo
```

More: [2-minute explainer](docs/how-redstring-works.html).

## MCP client config

Any MCP client (Claude Code, Claude Desktop, Cursor) can open a case file read-only:

```json
{"mcpServers": {"relate": {"command": "relate",
  "args": ["serve", "--read-only", "--database", "/ABS/PATH/data/cases/mule_daily_case.rl", "--mcp", "stdio"]}}}
```

Leave out `"--read-only"` on a copy to give the agent `write_cypher` for judgments.

## Prior work

None.
RedString was started on 2026-12-09, inside the contest period, and every line in this repo was written during it.
It reuses no earlier code of the author's.
It depends on these open-source libraries: Relate (`@relate/relate-wasm`, the `relate` CLI), React, Cytoscape.js, Transformers.js (`@huggingface/transformers`) with the `all-MiniLM-L6-v2` model, Vite, DuckDB and PyArrow.
The datasets are listed under [Licenses and attribution](#licenses-and-attribution).

## Licenses and attribution

The code is [MIT](LICENSE). The MIT license does not cover the third-party data; each slice keeps the license of its source. Licenses were checked on 2026-12-10.

- **ICIJ Offshore Leaks Database** ([source](https://offshoreleaks.icij.org/pages/database)): database under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/), contents under [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). Data from the International Consortium of Investigative Journalists (ICIJ) Offshore Leaks Database. The slices (`icij_case.json`, `bridge_atlas.json`, `icij_offshore_case.*`, the `icij_full.rl` release) are derived databases shared under ODbL 1.0. Presence in the ICIJ data does not mean that a person or company broke the law.
- **PaySim** ([source](https://www.kaggle.com/datasets/ealaxi/paysim1)): [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). E. A. Lopez-Rojas, A. Elmir, and S. Axelsson. "PaySim: A financial mobile money simulator for fraud detection". EMSS 2016. RedString selected rows, mapped each `step` to an hourly timestamp from 2024-01-01, and added display names.
- **IBM AMLworld `HI-Small`** ([source](https://www.kaggle.com/datasets/ealtman2019/ibm-transactions-for-anti-money-laundering-aml)): [CDLA-Sharing-1.0](https://cdla.dev/sharing-1-0/). E. Altman, J. Blanuša, L. von Niederhäusern, B. Egressy, A. Anghel, K. Atasu. "Realistic Synthetic Financial Transactions for Anti-Money Laundering Models". NeurIPS 2023 ([arXiv:2306.16424](https://arxiv.org/abs/2306.16424)). RedString added holder names, devices, IP subnets, name variants and the planted ring (`MULE-*`, `CYCLE-*`, `TX-RING-*`), marked `synthetic: true`.
- **all-MiniLM-L6-v2** ([sentence-transformers](https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2), ONNX by [Xenova](https://huggingface.co/Xenova/all-MiniLM-L6-v2)): [Apache 2.0](https://www.apache.org/licenses/LICENSE-2.0), unchanged in `web/public/models/`. Embeddings keep the license of the data they describe.
- **Fonts** (Instrument Serif, Inter, JetBrains Mono in `web/public/fonts/`): [SIL OFL 1.1](https://openfontlicense.org/).
