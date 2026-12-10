# RedString User Guide

RedString is a graph investigator.
It looks at the **links between accounts**, not at one account or one payment at a time.
You pick a dataset, then you search, trace, and expand the graph yourself.
No detector runs until you ask for it.
Everything runs inside your browser tab: no server, no login, no API key, and no data leaves your computer.

> New here? Open the playable 2-minute explainer first: click **How It Works** in the app's top bar, or open [`how-redstring-works.html`](how-redstring-works.html) in your browser.

## Contents

1. [Key words in plain English](#1-key-words-in-plain-english)
2. [Start the app](#2-start-the-app)
3. [The screen at a glance](#3-the-screen-at-a-glance)
4. [Try this in 60 seconds: a bank mule ring](#4-try-this-in-60-seconds-a-bank-mule-ring)
5. [Try this in 60 seconds: real offshore shells](#5-try-this-in-60-seconds-real-offshore-shells)
6. [Top bar and datasets](#6-top-bar-and-datasets)
7. [Explore tab](#7-explore-tab)
8. [The board, Film Reel, and Cypher X-Ray](#8-the-board-film-reel-and-cypher-x-ray)
9. [Right panel: dossier and actions](#9-right-panel-dossier-and-actions)
10. [Merger tab](#10-merger-tab)
11. [Evasion tab](#11-evasion-tab)
12. [Pipeline tab](#12-pipeline-tab)
13. [Load your own CSV (Column Mapper)](#13-load-your-own-csv-column-mapper)
14. [Save your work: Seal Card and Export SAR](#14-save-your-work-seal-card-and-export-sar)
15. [Command line (CLI)](#15-command-line-cli)
16. [Connect an AI assistant (MCP)](#16-connect-an-ai-assistant-mcp)
17. [FAQ](#17-faq)

## 1. Key words in plain English

| Word | Meaning |
|---|---|
| **Node** | A dot on the board: an account, a wallet, a company, a person, or a device. |
| **Link** | A line between 2 nodes: a payment, an ownership record, or a shared device. |
| **Hop** | One step along a link. "3 hops away" means 3 links in a row. |
| **Mule** | An account that receives stolen money and passes it on, so the trail is hard to follow. |
| **Pass-through** | An account that sends on almost all the money it receives, usually fast. |
| **Hub** | A node with many different counterparties. |
| **Cycle** | Money that leaves an account and comes back to it through other accounts. |
| **Smurfing** | Splitting one big payment into small ones, so each one stays under a bank's alarm limit. |
| **Flat rule** | A simple check on one payment or one account, for example "flag any payment of $9,200 or more". |
| **Red string** | A link that 2 records should not share: the same phone, the same IP, or a `SAME_AS` merge. |
| **Cypher** | The query language RedString uses to ask the graph questions. You do not need to know it. |
| **`.rl` file** | A RelateDB case file. The whole investigation is in one small file that you can copy and share. |
| **SAR** | Suspicious Activity Report: the report an investigator sends to the authorities. |

## 2. Start the app

```bash
cd web
npm install
npm run dev
```

Then open <http://localhost:5173/>.

On your first visit, the **Quick Guide** card opens.
It has 3 ways in:

- **Run the 60-second case** loads IBM AMLworld, applies the smurf split and the 45-min delay on the **Evasion** tab (both flat rules flip to MISSED, every graph check stays CAUGHT), selects `MULE-HUB1`, and plays **Auto-Walk** on the board hop by hop.
- **Real data: ICIJ merge** loads the **ICIJ Bridge Atlas** and walks the strongest real bridge, QUANTOCK LIMITED (Panama Papers `10076801`, Pandora Papers `240024102`).
  It shows both records as 2 separate islands, traces with no path, merges them with `[:SAME_AS]`, shows the nodes that are newly reachable within 3 hops in red with the measured count, and traces again: 1 hop.
  The BIGLAND pair is still on the **Merger** tab of **ICIJ Offshore (Real Shells)**.
- **Start investigating** closes the card and leaves an empty board.

Each scripted step shows a short caption on the board. Click **Stop** to end the script, or **Close** to hide the last caption.
Click **CLOSE ×** or press `Esc` to close the card.
Click **Guide** in the top bar to open it again.

## 3. The screen at a glance

```
+-----------------------------------------------------------------------------------------------+
| RedString RELATE 1.6 | DATASET [IBM AMLworld (Banks) v] |  nodes · edges · ms                   |
|                      |                                  |  How It Works  Guide  Seal Card  [Export SAR] |
+------------------------------+----------------------------------------------+-----------------+
| Explore Merger Evasion Pipeline | Film Reel  PLAY STEP RESET  ----o----     | Dossier         |
|                              |                                              |  Expand +1 Hop  |
| 01 Search                    |                                              |  Freeze / Cut   |
| 02 Find Connection           |              INVESTIGATION BOARD             |  Confirm  |     |
| 03 Pattern Finder            |                                              |  Whitelist      |
|   Pass-Through Hubs Cycles   |                                              | Auto Risk Score |
|   Auto Risk  + sliders       |----------------------------------------------| Freeze Impact   |
| Source                       | CYPHER X-RAY · Ready · 0 ms        Expand    | Overview        |
+------------------------------+----------------------------------------------+-----------------+
```

- **Top bar:** the **Dataset** picker, the load badge, help links, and the 2 save buttons.
- **Left panel:** 4 tabs: **Explore**, **Merger**, **Evasion**, **Pipeline**.
- **Center:** the investigation board, the **Film Reel** bar above it, and the **Cypher X-Ray** bar below it.
- **Right panel:** the dossier of the node you clicked, its actions, and the case overview.

The board starts empty.
It fills only when you search, trace a path, or run the Pattern Finder.

## 4. Try this in 60 seconds: a bank mule ring

1. In the **Dataset** picker, keep **IBM AMLworld (Banks)**.
   Wait until the badge shows `nodes · edges · ms` with a green dot.
2. On the **Explore** tab, under **03 Pattern Finder**, click **Pass-Through**.
   The query runs at once with the default sliders (**Min Pass-Through ≥ 75%**, **Max Hop Delay ≤ 60 min**).
   The top matches and their neighbors appear on the board in crimson.
   The first match is `MULE-HUB1` (97%, 8 relays), part of the planted synthetic calibration ring.
   Its row carries a **PLANTED CALIBRATION RING** tag, and planted rows are never counted as labelled illicit.
3. Drag **Max Hop Delay** down to `≤ 15 min`.
   The list and the board re-run by themselves.
4. Click the first result in the list.
   The right panel opens its dossier and the **Freeze Impact** numbers.
5. Click **Expand +1 Hop** 2 or 3 times.
   Each click adds that node's neighbors to the board.
6. Under **02 Find Connection**, type `MULE-V01` in **From ID** and `MULE-CASH` in **To ID**, then click **Trace Path**.
   The result reads `Connected in 4 hops: MULE-V01 → MULE-HUB1 → MULE-L2B → MULE-L3 → MULE-CASH`, and that chain turns ink-black.
7. Click **PLAY** on the **Film Reel** bar to replay the payments in time order.
8. Click **Export SAR** to save your report.

## 5. Try this in 60 seconds: real offshore shells

1. In the **Dataset** picker, choose **ICIJ Offshore (Real Shells)**.
   This is 100% real public data from the ICIJ Offshore Leaks Database.
2. Under **01 Search**, type `bigland`.
   Click **BIGLAND ENTERPRISES INC.** (`12175695`) to put it on the board.
3. Under **02 Find Connection**, type `12175695` and `12175731`, then click **Trace Path**.
   The result reads `No connection within 6 hops`.
   The database sees 2 strangers.
4. Click the **Merger** tab.
   Find **BIGLAND ENTERPRISES INC. = BIGLAND ENTREPRISES INC.** (note the spelling).
5. Click **Merge (:SAME_AS)**.
   A crimson red string joins the 2 records, and a badge shows **+9 newly bridged nodes**.
6. Go back to **Explore** and click **Trace Path** again.
   Now the 2 records connect in 1 hop.
7. On the **Merger** tab, click **Undo Merge** to reverse it.
   Nothing was deleted.
8. Click **Seal Card** to save a one-page `.svg` summary.

Presence in the ICIJ data does not mean wrongdoing.

## 6. Top bar and datasets

| Control | What it does |
|---|---|
| **Dataset** picker | Loads a dataset into the in-browser database. The 3 built-in datasets each keep their own saved workspace (see [section 9](#9-right-panel-dossier-and-actions)), so your merges, freezes, feedback, walk stamps, and Evasion changes come back when you return to a dataset or reload the page. |
| Badge (`nodes · edges · ms`) | How much data is loaded and how long the load took. |
| **How It Works** | Opens the playable explainer in a new tab. |
| **Guide** | Opens or closes the **Quick Guide** card. |
| **Export Case** | Downloads the whole case as `redstring-case-<dataset>.json`, with every `(:Judgment)` and `[:SAME_AS]` merge. Open it again with **Open Case File (.json)…**, or turn it into a `.rl` with the CLI. |
| **Seal Card** | Downloads an `.svg` case card. See [section 14](#14-save-your-work-seal-card-and-export-sar). |
| **Export SAR** | Downloads a `.md` SAR dossier. See [section 14](#14-save-your-work-seal-card-and-export-sar). |

The **Dataset** picker has these choices:

| Choice | What loads | Real or simulated |
|---|---|---|
| **IBM AMLworld (Banks)** | One 24h window of the 4.15M-row IBM AMLworld `HI-Small` Parquet: 825 accounts and 855 payments, plus synthetic device and IP links and a planted mule ring (`MULE-*`). | Simulated benchmark with laundering labels. The device, IP, and name-variant links are synthetic. |
| **PaySim (Mobile Money)** | A slice of the 6.36M-row PaySim log: 1,535 wallets and merchants and 1,092 transfers and cash-outs, built around 220 fraud transfers plus every real 2-hop chain that touches fraud. | Simulated from real mobile-money logs, with fraud labels. |
| **ICIJ Offshore (Real Shells)** | 640 nodes (486 shell entities, 118 officers, 36 intermediaries) and 600 ownership links. | 100% real public records. No fraud labels. |
| **ICIJ Bridge Atlas (full leak graph)** | The top 25 strong-evidence spelling bridges from the full 2,016,521-node Offshore Leaks graph, each side with a capped 2-hop neighbourhood (768 nodes). Its **Merger** tab lists these bridges with their evidence, source leaks, tier, and full-graph 3-hop reach before and after a merge. See `data/findings/spelling-bridges.md`. | 100% real public records. Each bridge is a candidate spelling twin, not a proven identity. |
| **Load Your Own CSV…** | Opens the Column Mapper. See [section 13](#13-load-your-own-csv-column-mapper). | Your data, read only in this tab. |
| **Open Case File (.json)…** | Opens a case bundle, for example one from `extract_case.py`, from **Export Case**, or from an AI agent. Its `judgments` become `(:Judgment)-[:DECIDED]->(target)` nodes. | Your file, read only in this tab. |
| **Open Real Agent Session (Claude over MCP)** | The IBM case after a recorded session: an analyst's 2 judgments and the [:SAME_AS] merge, plus the judgment Claude wrote over Relate MCP, citing 11 nodes. Transcript: `docs/mcp-session.md`. | The ring is planted calibration data, and both the analyst and the agent say so. |

After you load a CSV, a **Your CSV · *filename*** choice also appears in the picker.

## 7. Explore tab

The **Explore** tab has 3 numbered tools and a **Source** note.
The **Source** note at the bottom tells you where the loaded data comes from.

### 7.1 01 Search

Type a name or an ID.
Search uses a Relate full-text index over ids and names, so it is fuzzy and ranked: `bigland` also finds `BIGLAND ENTREPRISES`, and `bigalnd~` still finds both spellings.
Each word matches as a prefix or within 1-2 letters, and nodes that match more words rank higher.
You can also type full-text syntax directly (`~`, `*`, `AND`).
Up to 8 matches show with their relevance score; if the index finds nothing, a plain substring search runs instead.
The **Cypher X-Ray** shows the query.
Click a match to put that node alone at the center of the board and open its dossier.

### 7.1b 04 Semantic Search

On datasets whose bundle carries embeddings (IBM AMLworld, ICIJ, ICIJ Bridge Atlas), **04 Semantic Search** finds records by meaning, for example "nominee directors in the British Virgin Islands".
The first search loads a 23 MB model from this site once; a progress line shows while it loads.
One Relate query fuses the vector index, the full-text index and graph links; the **Cypher X-Ray** shows it.
**Show on board** draws the result, its identical twins and its direct links.

### 7.2 02 Find Connection (Trace Path)

1. Type a **From ID** and a **To ID**.
   Or click a node on the board, then click **Use selected** next to the box.
2. Click **Trace Path** (or press `Enter`).

RedString runs a `SHORTEST 1` path query of up to 6 hops, in any direction, and skips audit notes:

```cypher
MATCH p = SHORTEST 1 (a {id: $from})-[*1..6]-(b {id: $to})
WHERE NONE(n IN nodes(p) WHERE n:Judgment)
RETURN [n IN nodes(p) | n.id] AS ids, length(p) AS hops
```

- If a path exists, the message reads `Connected in N hops: A → B → C`, and the path links turn ink-black on the board.
- If no path exists, the message reads `No connection within 6 hops between A and B.`

### 7.3 03 Pattern Finder

Pick one of 4 modes.
Clicking a mode runs it at once.
After that, every slider change re-runs the query by itself.
Click **Find** to run it again by hand.

| Mode | What it finds | Sliders (default) |
|---|---|---|
| **Pass-Through** | Nodes that receive money and send it on fast, where money out is close to money in. | **Min Pass-Through** `≥ 75%` (50 to 100). **Max Hop Delay** `≤ 60 min` (15 to 240). |
| **Hubs** | Nodes with many distinct counterparties. Shows in-links and out-links. | **Min Connections** `≥ 5` (2 to 10). |
| **Cycles** | Nodes where money leaves and comes back, inside a time window. | **Max Loop Length** `≤ 4 hops` (2 to 5). **Max Loop Window** `≤ 240 min` (15 to 240). |
| **Auto Risk** | A 0-100 score per account from 5 label-free signals. | **Min Risk Score** `≥ 35` (0 to 100). |

Each slider value goes into the Cypher query as a parameter.
Nothing is hard-coded.

**Results:**

- Up to 25 matches, ranked, with a number on the right (pass-through %, connection count, loop count, or risk score) and a short reason line.
- The top 10 matches and their direct neighbors go on the board.
- Click a row to center the board on that node.
- On labelled datasets (IBM, PaySim), a line reads **"Check against dataset labels (never used to search): N of M real rows labelled illicit."**
  The labels are only shown, never used to find matches.
  Rows from the planted calibration ring carry a **PLANTED CALIBRATION RING** tag. They are left out of N and M and counted on their own, for example **"0 of 0 real rows labelled illicit · 7 planted calibration rows, not counted."**
  The PaySim slice is built around fraud, so this ratio is higher than in the full data.
- If nothing matches, the note reads **"No node matches these thresholds. Loosen a slider."**

**Auto Risk signals** (no labels used):

| Signal | Points |
|---|---:|
| Pass-through ratio (money out is 75% to 105% of money in) | +30 |
| Fast relay (money in, then out, within 60 min; never on a case without timestamps) | +25 |
| Fan-in/out burst (3 or more senders or receivers) | +20 |
| Circular flow (a 2, 3, or 4-account loop) | +25 |
| Shared infra (shares a device or IP with another account) | +20 |
| 2-hop risk propagation (next to a HIGH or confirmed account) | +15 |

The total is capped at 100.
Tiers: **HIGH** 60 or more, **MEDIUM** 35 or more, **LOW** above 0, **BENIGN** 0.
Auto Risk scores money flow, so it returns nothing on ICIJ (ownership links, not transfers).
Use **Hubs** there.

## 8. The board, Film Reel, and Cypher X-Ray

### 8.1 Investigation board

| Look | Meaning |
|---|---|
| Hollow ring | Account or wallet |
| Solid crimson | Flagged (part of your current search, path, or pattern result) |
| Hollow brass ring | Officer (ICIJ) |
| Green-edged rounded square | Shell entity (ICIJ) |
| Black hexagon | Intermediary (ICIJ) |
| Black diamond | Device or IP subnet (IBM only, synthetic) |
| Small black square | `(:Judgment)` audit node (analyst, rule, or walk stamp) |
| Crimson-edged square with an `agent:` label | `(:Judgment)` written by an AI agent |
| White ring, blue dashed edge | Frozen node |
| Blue-washed node, blue line | Cut off 1-3 hops downstream of the frozen node |
| Ink-black line | A link on your traced path or between 2 flagged nodes. A traced path stays ink-black through a frozen node. |
| Dashed crimson line | Red string: shared device or shared IP |
| Thick solid crimson line labelled `SAME_AS` | An identity merge (`[:SAME_AS]`), always drawn this way, even on a traced path |
| Pale dashed line | A direct link of the frozen node |
| Thick crimson line | The Auto-Walk path so far |
| Solid ink ring with a soft halo | A branch Auto-Walk inspected but did not take |

- Hover a node to see its type, full name, and ID.
- Click a node to open its dossier on the right.
- Drag to pan, scroll to zoom.
- The 3 corner buttons are **Fit graph**, **Zoom in**, and **Zoom out**.
- A legend sits in the board corner. It lists only what the board shows.

### 8.2 Film Reel

The bar above the board replays the payments on the board in time order.
It shows on IBM, PaySim, and CSV data, when the board has payments.
It does not show on ICIJ (ownership links) or on a case file without timestamps.

| Control | What it does |
|---|---|
| **PLAY** / **PAUSE** | Plays the payments one timestamp at a time. |
| **STEP** | Moves forward one timestamp. |
| **RESET** | Shows the full graph again. |
| Slider | Jump to any point in time. |
| Readout | Time, money moved so far, and step number (for example `3/9`). |

### 8.3 Cypher X-Ray

The bar below the board reads **CYPHER X-RAY · *last query name* · *ms***.
It is collapsed by default.
Click the bar (or press `Enter` on it) to expand it.

When it is open, you see:

- The exact Cypher behind the current view, on the left. You can edit it.
- The first 12 result rows as JSON, on the right.
- A **Run Cypher** button that runs your edited query against the loaded data.

Click **Collapse** to close it.

## 9. Right panel: dossier and actions

Before you click a node, the panel says: *"Click any node on the board to open its dossier."*

After you click a node:

| Section | What it shows |
|---|---|
| **Dossier** | Node type, full name, and ID. A **LABELLED ILLICIT** tag shows when the dataset labels this node as illicit. Planted calibration accounts show **PLANTED CALIBRATION RING** instead, with a note that the label is ours. |
| **Actions** | **Expand +1 Hop**, **Freeze / Cut Node**, **Confirm Suspicious**, **Whitelist Benign**. |
| **Auto Risk Score** | Shows after you run **Auto Risk**: the score out of 100, the tier, and the reasons. |
| **Freeze Impact** (1-3 hops) | **Downstream nodes cut off**, **Direct links cut**, and **Volume halted** (volume is hidden on ICIJ). |
| **Judgments** | Every `(:Judgment)` on this node: actor, status, note, and cited ids. Agent judgments (`actor` starts with `agent:`) carry an **AGENT** tag and a crimson rule. Click the cited ids to draw that path on the board. |
| **Agent Judgments** | Before you click a node, if the case holds agent judgments, they are listed here. |
| **Overview** | Case title, engine mode, where the store lives, and privacy summary. Always visible. |

**Actions:**

- **Expand +1 Hop** adds every neighbor of the selected node to the board (up to 60).
  The note says how many new nodes appeared.
  Click a new node and expand again to keep walking.
- **Freeze / Cut Node** marks the node as frozen, writes a `(:Judgment)` with status `FROZEN`, and tints the nodes it cuts off 1-3 hops downstream.
  Click **Unfreeze Node** to undo.
- **Confirm Suspicious** writes a `(:Judgment)` audit node with status `CONFIRMED_MULE`.
  That node then scores 100 in Auto Risk.
  If you already ran Auto Risk, the note lists the neighbors whose score went up.
- **Whitelist Benign** writes a `(:Judgment)` with status `WHITELISTED_BENIGN`.
  Auto Risk then scores that node 0.
- Click the same button again (**Undo Suspicious** / **Undo Benign**) to clear it.

## 10. Merger tab

Lists pairs of names that are probably the same person or company, spelled differently.
Each row shows both names, both IDs, and the reason.

- **Merge (:SAME_AS)** writes a `[:SAME_AS]` link between the 2 records and a `(:Judgment)` audit note.
  The board centers on the pair.
  A badge shows the 3-hop reach before and after, for example **+9 newly bridged nodes**.
  If the 2 records were already close, it reads **No new reach: already linked within 3 hops**.
- **Undo Merge** removes the link and the note.

Real ICIJ pairs: `BIGLAND ENTERPRISES INC. = BIGLAND ENTREPRISES INC.` (+9) and `MOSSFON NOMINEES = MOSSFON NOMINEES LIMITED` (+10).
On IBM and CSV data, the tab lists account-holder name variants (for example `Rahul Sharma` and `R. Sharma`).
IBM AMLworld has no names, so every IBM holder name is generated, and pairs from the planted ring carry the **PLANTED CALIBRATION RING** tag.
If a dataset has no likely duplicates, the tab reads **No fuzzy duplicate names in this dataset.**

## 11. Evasion tab

Here you play the launderer and try to hide the planted mule ring.
It works only on **IBM AMLworld (Banks)**.
On any other dataset, click **Switch to IBM AMLworld**.

Each button runs a real Cypher write on the ring:

| Button | What it changes |
|---|---|
| **01 Split $9,400 into 4 × $2,350 smurfs** | Replaces one large payment with 4 small ones. |
| **02 Insert extra mule hop (MULE-GHOST)** | Adds a new mule account in the middle of the chain. |
| **03 Add 45-min delay between hops** | Makes the mules wait 45 minutes before they pass the money on. |
| **04 Swap mule to burner device** | Moves one mule to a new phone, so it no longer shares a device. |
| **Reset Clean Ring** | Reloads the original ring. |

The table scores each check after every change:

- **FLAT** rows: **Single-Tx ≥ $9,200** and **1-Hop < 15m Velocity**.
- **GRAPH** rows: **Pass-Through Chain**, **Smurfing Hub**, **Circular Cycle**, and **QPP {2,5} + Shared Infra**.
- **Result** is **CAUGHT**, **MISSED**, or **N/A**.
  **Circular Cycle** is **N/A** on purpose, because this ring has no loop.

On the clean ring every FLAT and GRAPH check is **CAUGHT**.
Smurfing beats **Single-Tx ≥ $9,200**, and the delay beats **1-Hop < 15m Velocity**.
The extra hop and the burner device change no result.
Every GRAPH check stays **CAUGHT** after all 4 changes.
**Pass-Through Chain** looks for 3 linked mules where each one sends on 70% to 105% of what it received within 60 minutes of its first inflow, summed per account, so splits and fan-in do not break it.

When any check shows **MISSED**, the **Tighten Cypher Rule** button appears.
It widens the velocity window to 2 hours and changes the amount check to a 24-hour total per counterparty.
Changes you make after that are scored against the patched rules.

## 12. Pipeline tab

A reference card for the warehouse-to-browser pipeline.
There are no buttons on this tab.

- **Architecture:** rows scanned and DuckDB scan time for the loaded dataset (when its bundle has them), plus the `extract_case.py` case radius (3 hops) and supernode cap (200).
- **Reactive Benchmark** (from `data/cases/reactive_benchmark.json`): ring recall for RedString against random picks at the same review budget (98.2% vs 86.8%), and precision for RedString against the unfiltered 2-hop neighbourhood (59.3% vs 50.2%).
- **Scale Boundary:** the 4 steps from warehouse triage to analyst labels.
- **Run Locally:** 4 commands: carve a case around a seed, run the blind daily scan, run the benchmark, and serve a case over MCP.

See [section 15](#15-command-line-cli) for the full commands, including `--mode blind`.

## 13. Load your own CSV (Column Mapper)

Any transaction export works, as long as it has a header row and a sender and receiver column.

1. In the **Dataset** picker, choose **Load Your Own CSV…**.
   The **Map Your Columns** window opens.
2. Get a file in one of 3 ways:
   - Click **Choose .csv File**.
   - Drag a file onto the box (**Or drop a file here.**).
   - Click **Use Sample CSV** to load a ready-made example (a smurfing hub, a pass-through chain, a 4-account wash loop, and normal payments).
     **Download Sample CSV** saves that example as `redstring-sample-transactions.csv`.
3. The window shows the file name, row count, and column count.
4. Check the 4 dropdowns.
   RedString guesses them from the header names:

   | Dropdown | Required | Example headers it auto-guesses | If you pick None |
   |---|---|---|---|
   | **Source Column** | Yes | `from_id`, `sender`, `src`, `payer`, `nameOrig` | (cannot load) |
   | **Target Column** | Yes | `to_id`, `receiver`, `beneficiary`, `payee`, `nameDest` | (cannot load) |
   | **Amount Column** | No | `amount`, `amt`, `value` | **None (every link = 1)** |
   | **Timestamp Column** | No | `ts`, `timestamp`, `time`, `date`, `step` | **None (use row order)** |

5. Look at the preview table below the dropdowns.
   It shows the first 3 data rows.
   Each mapped column header carries a tag: **SOURCE**, **TARGET**, **AMOUNT**, or **TIME**.
6. Click **Load Into RelateDB**.
   The data loads, the picker switches to **Your CSV · *filename***, and the **Explore** tab opens.

**Rules:**

- Maximum 20,000 data rows.
- Timestamps can be a date string, epoch seconds, or epoch milliseconds.
  A plain number such as PaySim `step` is read as seconds, so the order is right but minute-based sliders do not match real hours.
- `$`, commas, and spaces in amounts are ignored.
- Rows with an empty sender or receiver, the same sender and receiver, a bad amount, or a bad timestamp are skipped.
  The **Source** note on the **Explore** tab says how many rows were skipped.
  If no row is usable, the window shows up to 3 error messages with line numbers.
- Optional extra columns named exactly `holder_from`, `holder_to`, `currency`, or `payment_format` are kept.
  `holder_from` and `holder_to` feed the **Merger** tab.
- The file is parsed in your browser tab and never uploaded.

Example:

```csv
from_id,to_id,amount,ts,holder_from,holder_to,currency,payment_format
V-101,HUB-77,4800.00,2026-12-01T08:00:00.000Z,Sunita Rao,Rahul Sharma,USD,UPI
HUB-77,MULE-A,9400.00,2026-12-01T08:15:00.000Z,Rahul Sharma,R. Sharma,USD,IMPS
```

## 14. Save your work: Seal Card and Export SAR

| Button | File | Contents |
|---|---|---|
| **Seal Card** | `redstring-evidence-card-<dataset>.svg` | A one-page image: case, last query, node and edge count, the Cypher, query time, frozen or selected node, freeze impact, and merge count. |
| **Export SAR** | `redstring-sar-<dataset>.md` | Case, export time, engine, last action, selected node, frozen node, freeze blast radius, analyst feedback, merge count, the last Cypher with its time and row count, and an escalation checklist. |

`<dataset>` is `ibm`, `paysim`, `icij`, `custom`, or `case`.

## 15. Command line (CLI)

Install Relate:

```bash
curl -sSfL https://relatedb.ai/install.sh | bash
```

Run these from the repository root.

```bash
# Check every artifact (expect: ALL CHECKS PASSED)
python3 scripts/verify_all.py

# Daily scan (manual), demo mode: Parquet -> .rl case file + SAR vault + digest (needs: pip install duckdb)
python3 scripts/daily_mule_scan.py
python3 scripts/daily_mule_scan.py --date 2022-09-05 --window-hours 72

# Daily scan (manual), blind mode: labels held out until after scoring, no synthetic rings
python3 scripts/daily_mule_scan.py --mode blind --out-rl data/cases/blind_scan_case.rl \
  --out-digest data/cases/blind_digest.md --out-json data/cases/blind_case.json

# Show the daily alerts in the case file
relate --read-only -d data/cases/mule_daily_case.rl \
  "MATCH (j:Judgment)-[:DECIDED]->(a:Account) RETURN j.id, j.status, a.id, a.holder_name ORDER BY j.id LIMIT 15"

# Where does money from MULE-HUB1 land in 2 to 5 hops?
relate --read-only -d data/cases/mule_daily_case.rl \
  "MATCH p = (src:Account {id: 'MULE-HUB1'})-[:SENT]->{2,5}(dst:Account) RETURN DISTINCT dst.id AS reached, length(p) AS hops ORDER BY hops"

# Top offshore intermediaries in the real ICIJ slice
relate --read-only -d data/cases/icij_offshore_case.rl \
  "MATCH (i:Intermediary)-[:INTERMEDIARY_OF]->(e:Entity) RETURN i.name AS intermediary, count(e) AS entities ORDER BY entities DESC LIMIT 5"

# Same audit trail, read from the Markdown Vault of SAR notes
relate --snapshot-format markdown --markdown-body-properties text -d data/cases/sar-vault \
  "MATCH (j:Judgment)-[:DECIDED]->(a:Account) RETURN j.name, a.name LIMIT 5"
```

The demo scan writes `data/cases/mule_daily_case.rl`, `data/cases/daily_digest.md`, the `data/cases/sar-vault/` notes, and the browser data `web/public/data/mule_case.json`.
The IBM data covers 2022-09-01 to 2022-09-14.
Use `--window-hours` 10 or more to keep the synthetic test rings.
`scripts/slice_open_datasets.py` rebuilds the PaySim and Elliptic `.rl` files and browser bundles.
The scan is a manual command, not a scheduled job, because it needs the raw IBM Parquet file, which is not in the repo.
CI (`.github/workflows/ci.yml`) builds the web app and runs `npm run check` and `verify_all.py` on every push.

## 16. Connect an AI assistant (MCP)

Relate has a built-in MCP server.
It lets Claude Desktop, Cursor, or another MCP client read a case file on your computer.
`--read-only` makes sure the assistant cannot change the file.

```bash
# stdio (the client starts Relate itself)
relate serve --read-only --database data/cases/mule_daily_case.rl --mcp stdio

# HTTP on http://127.0.0.1:7475/mcp
scripts/start_mcp.sh                                    # IBM mule case
scripts/start_mcp.sh data/cases/icij_offshore_case.rl   # ICIJ case
scripts/start_mcp.sh data/cases/elliptic_case.rl        # Elliptic Bitcoin case
```

Client configuration and example prompts are in [`mcp-guide.md`](mcp-guide.md).

## 17. FAQ

**Does my data leave my computer?**
No.
The database runs inside your browser tab (RelateDB WASM).
CSV files are parsed in the browser and are never uploaded.

**Is the data real?**
Elliptic and ICIJ are 100% real public data.
IBM AMLworld and PaySim are simulated benchmarks with fraud labels.
The device, IP, and name-variant links in IBM AMLworld are synthetic and marked `synthetic: true`.
So are the 13 planted calibration accounts (`MULE-*`, `CYCLE-*`) and their transfers; the app tags them **PLANTED CALIBRATION RING**.

**The board is empty. What do I do?**
That is the normal start.
Search a node, trace a path, or click a Pattern Finder mode.
If a pattern has no matches, loosen a slider.

**Why does Auto Risk show nothing on ICIJ?**
Auto Risk scores money flow between accounts.
ICIJ holds ownership links, not transfers.
Use **Hubs** instead.

**Why does Trace Path say "No connection"?**
The 2 nodes are more than 6 hops apart, or not linked at all.
Try a **Merge** on the **Merger** tab, then trace again.

**I made many changes. How do I start over?**
Click **Clear workspace** in the **Overview** section.
This deletes the saved workspace for this dataset and reloads the clean data, without your freezes, merges, feedback, walk stamps, or Evasion changes.
On the **Evasion** tab, **Reset Clean Ring** does the same for IBM AMLworld.

**Does a reload keep my work?**
Yes, for the 3 built-in datasets.
Each one runs in its own Relate store in the browser's private file system (OPFS), so a reload opens the saved store instead of importing the data again.
A restored merge shows the bridged count the Merger measured when you merged.
The **Overview** says **Workspace saved on this device**.
If the browser cannot open OPFS, or the workspace is already open in another tab, the tab runs in memory and the **Overview** says so.
CSV uploads and opened case files always run in memory; use **Export Case** to keep them.

**Why is the Evasion tab empty?**
It works only on **IBM AMLworld (Banks)**, because the planted ring lives there.
Click **Switch to IBM AMLworld**.

**Why do I not see the Film Reel?**
It shows only when the board has payments with timestamps, and never on ICIJ.

**Does "N of M real rows labelled illicit" mean precision?**
No.
It is a sanity check on a slice that was built around labelled fraud.
For an honest number, see the blind evaluation in the [README](../README.md#honest-evaluation).

**Why do some numbers differ between the explainer page and the app?**
Stages 2 and 4 of the explainer are simplified toys.
The app shows the real numbers.

**Does being in the ICIJ data mean someone did something wrong?**
No.
Presence in the ICIJ Offshore Leaks data does not mean wrongdoing.
