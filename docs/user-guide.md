# RedString User Guide

RedString helps you find money-mule rings and hidden offshore ownership.
It looks at the **links between accounts**, not at one account or one payment at a time.
Everything runs inside your browser tab.
No server, no login, no API key, and no data leaves your computer.

> New here? Open the playable 2-minute explainer first: click **How It Works** in the app's top bar, or open [`how-redstring-works.html`](how-redstring-works.html) in your browser.

## Contents

1. [Key words in plain English](#1-key-words-in-plain-english)
2. [Start the app](#2-start-the-app)
3. [The screen at a glance](#3-the-screen-at-a-glance)
4. [Try this in 60 seconds: Case 1 (mule ring)](#4-try-this-in-60-seconds-case-1-mule-ring)
5. [Try this in 60 seconds: Case 2 (offshore leaks)](#5-try-this-in-60-seconds-case-2-offshore-leaks)
6. [Every feature, one by one](#6-every-feature-one-by-one)
7. [Bring your own CSV](#7-bring-your-own-csv)
8. [Command line (CLI)](#8-command-line-cli)
9. [Connect an AI assistant (MCP)](#9-connect-an-ai-assistant-mcp)
10. [FAQ](#10-faq)

## 1. Key words in plain English

| Word | Meaning |
|---|---|
| **Mule** | A bank account that receives stolen money and passes it on, so the trail is hard to follow. |
| **Mule hub** | One mule that collects money from many victims, then sends it on. |
| **Cash-out** | The last account in the chain, where the criminals take the money out. |
| **Smurfing** | Splitting one big payment into several small ones, so each one stays under a bank's alarm limit. |
| **Flat rule** | A simple bank check that looks at one payment or one account, for example "flag any payment of $9,200 or more". |
| **Graph** | A map of accounts (dots) and payments or shared devices (lines). |
| **Red string** | A link that two accounts should not share, such as the same phone or the same IP address. |
| **Lens** | A saved detective question that RedString asks the graph, for example "show me money that passes through 3 accounts in under 1 hour". |
| **Cypher** | The query language that RedString uses to ask the graph questions. You do not need to know it. |
| **`.rl` file** | A RelateDB case file. The whole investigation is in one small file that you can copy and share. |
| **SAR** | Suspicious Activity Report: the report an investigator sends to the authorities. |

## 2. Start the app

```bash
cd web
npm install
npm run dev
```

Then open <http://127.0.0.1:5173/> (or <http://localhost:5173/>).

On your first visit, the **Start Here in 4 Clicks** card opens.
Click **Got it, start investigating** (or press `Esc`) to close it.
Click **Quick Guide** in the top bar to open it again.

## 3. The screen at a glance

```
+----------------------------------------------------------------------------------------------+
| RedString | [Case 1: Fintech Mule Watchdog (IBM AML)] [Case 2: Real ICIJ Offshore Leaks]       |
|           |     nodes · edges · ms | Quick Guide | How It Works | Export SAR (.md) | Seal Case Card (.svg) |
+--------------------------+------------------------------------------+-----------------------+
| Lenses | Evasion Lab |    | Film Reel  > >| reset  ---------o------   | Node Dossier &        |
| Merger | Daily Cron       |                                          | Freeze Simulator      |
|                          |            CORKBOARD (graph)              |                       |
|  (tab content)           |                                          | Top 5 Keystone Mules  |
|                          |------------------------------------------|                       |
|                          | CYPHER 25 X-RAY   [Run Cypher]            | Case Overview         |
+--------------------------+------------------------------------------+-----------------------+
```

- **Top bar:** pick a case, open help, and save your work.
- **Left panel:** 4 tabs: **Lenses**, **Evasion Lab**, **Merger**, **Daily Cron**.
- **Center:** the corkboard (graph), the **Film Reel** bar above it, and the **Cypher X-Ray** drawer below it.
- **Right panel:** details about the account you clicked, the freeze simulator, and the best accounts to freeze.

On screens narrower than about 1440 px, the green "nodes · edges · ms" badge is hidden to keep the top bar on one line.

## 4. Try this in 60 seconds: Case 1 (mule ring)

1. Click **Case 1: Fintech Mule Watchdog (IBM AML)** in the top bar.
   Wait until the board shows a graph.
2. On the **Lenses** tab, click **Rapid Pass-Through Chains**.
   The accounts it finds turn red on the board.
3. On the **Film Reel** bar, click **Play** (the triangle).
   Each payment lights up in time order, and the readout shows how much money has moved.
4. In the right panel, under **Top 5 Keystone Mules**, click **#1**.
   The panel shows **Downstream accounts cut off**, **Direct transfers cut**, and **Volume halted**.
5. Click **Simulate Freezing Account**.
   The account turns blue and its payment lines turn gray and dashed.
6. Click the **Evasion Lab** tab.
   Click the 4 numbered tricks one after the other.
   In the table, the **FLAT** rows change to **MISSED** while the **GRAPH** rows stay **CAUGHT**.
7. Click **Tighten Cypher Rule** to patch the rules, then click **Reset Clean Ring** to start over.
8. Click **Export SAR (.md)** to save your report.

## 5. Try this in 60 seconds: Case 2 (offshore leaks)

1. Click **Case 2: Real ICIJ Offshore Leaks** in the top bar.
   This is 100% real public data from the ICIJ Offshore Leaks Database.
2. On the **Lenses** tab, click **Top Offshore Intermediary Hubs**.
   You see the law firms and agents that created the most shell companies.
3. Click **Officers Controlling Multiple Shells** to see people linked to 2 or more companies.
4. Click the **Merger** tab.
   Find **BIGLAND ENTERPRISES INC. ↔ BIGLAND ENTREPRISES INC.** (note the spelling).
5. Click **Merge (:SAME_AS)**.
   A red string joins the two records on the board, and a green badge shows **+9 newly bridged nodes**.
6. Click **Undo Merge** to reverse it.
   Nothing was deleted.
7. Click **Seal Case Card (.svg)** to save a one-page summary image.

Presence in the ICIJ data does not mean wrongdoing.

## 6. Every feature, one by one

### 6.1 Top bar

| Control | What it does |
|---|---|
| **Case 1: Fintech Mule Watchdog (IBM AML)** | Loads a one-day slice of the IBM AMLworld benchmark: 825 accounts and 855 payments, plus synthetic device and IP links. Resets all your changes. |
| **Case 2: Real ICIJ Offshore Leaks** | Loads a real slice of the ICIJ Offshore Leaks Database: 640 nodes (486 entities, 118 officers, 36 intermediaries) and 600 relationships. Resets all your changes. |
| Green badge (`nodes · edges · ms`) | How much data is loaded and how long it took. |
| **Quick Guide** | Opens or closes the **Start Here in 4 Clicks** card. |
| **How It Works** | Opens the playable explainer page in a new tab. |
| **Export SAR (.md)** | Downloads `redstring-sar-mule.md` or `redstring-sar-icij.md`. It contains the case name, export time, active lens, frozen account, freeze impact, number of merges, the last query with its time and row count, and an escalation checklist. |
| **Seal Case Card (.svg)** | Downloads `redstring-evidence-card-mule.svg` or `-icij.svg`: a one-page image with the case, lens, graph size, query, freeze impact, and merges. |

### 6.2 Lenses tab

A short banner at the top tells you where the data comes from.
Below it is the list of lenses.
Click a lens to run it.
The board then shows the accounts it found and their direct neighbors.
The number on the right of each lens is how many results it has.

**Case 1 lenses**

| Lens | What it finds |
|---|---|
| **Rapid Pass-Through Chains** | Money that hops across 3 accounts within 60 minutes, where each hop keeps 70% to 105% of the value. |
| **Fan-In / Fan-Out Smurfing Hubs** | Accounts that receive from 3 or more senders and forward 75% or more within 2 hours. |
| **Time-Ordered Circular Wash Loops** | Loops of 4 accounts where the money returns to where it started, in time order. |
| **Shared Herder Infra (Red String)** | Accounts that share a device or an IP subnet (synthetic data for testing). |
| **Proactive Daily Alerts (:Judgment)** | Accounts that the nightly scan already flagged. |

Below the lenses, Case 1 also shows:

- **Ground-Truth Benchmark (IBM HI-Small Slice):** for each detector, the number of hits, true positives (TP), false positives (FP), precision, and recall against the IBM laundering labels.
  Each detector looks for one pattern, so low recall for one detector is normal.
- **Bring Your Own Transactions:** load your own CSV.
  See [section 7](#7-bring-your-own-csv).

**Case 2 lenses**

| Lens | What it finds |
|---|---|
| **Top Offshore Intermediary Hubs** | Law firms and agents that created the most shell companies. |
| **2-Hop Officer → Shell → Intermediary** | Chains from a person, through a shell company, to the agent that set it up. |
| **Officers Controlling Multiple Shells** | People linked to 2 or more shell companies. |
| **Entity-Resolved Bridges (:SAME_AS)** | Links created by your merges in the **Merger** tab. Empty until you merge. |

### 6.3 Evasion Lab tab (Case 1 only)

Here you play the criminal and try to hide the planted mule ring.
Each button changes the ring for real inside the in-browser database.

| Button | What it changes |
|---|---|
| **1. Split $9,400 into 4 × $2,350 Smurfs** | Replaces one large payment with 4 small ones. |
| **2. Insert Extra Mule Hop (MULE-GHOST)** | Adds a new mule account in the middle of the chain. |
| **3. Add 45-Min Delay Between Hops** | Makes the mules wait 45 minutes before they pass the money on. |
| **4. Swap Mule to Burner Device** | Moves one mule to a new phone, so it no longer shares a device. |
| **Reset Clean Ring** | Reloads the original ring. |

The table under the buttons scores each check:

- **FLAT** rows: **Single-Tx ≥ $9,200** and **1-Hop < 15m Velocity**.
- **GRAPH** rows: **Pass-Through Chain**, **Smurfing Hub**, **Circular Cycle**, and **QPP {2,5} + Shared Infra**.
- **Result** is **CAUGHT**, **MISSED**, or **N/A**.
  **Circular Cycle** stays silent on purpose, because this ring has no loop.

When any check shows **MISSED**, the **Tighten Cypher Rule** button appears.
It widens the time window to 2 hours, changes the amount check to a 24-hour total, and changes the pass-through check to follow any path of 2 to 5 hops.
Tricks you use after that are scored against the patched rules.

If you uploaded a CSV, the lab shows **Reload IBM Slice**, because the planted ring is not in your file.
On Case 2, it shows **Switch to Fintech Mule Case**.

### 6.4 Merger tab

Lists pairs of names that are probably the same person or company spelled differently.
Each row shows both names, both IDs, and the reason (for example "Initial / abbreviated given name").

- **Merge (:SAME_AS)** adds a `[:SAME_AS]` link between the two records and a `(:Judgment)` note that records the merge.
  The board zooms to the pair.
  A badge shows how many new nodes are now reachable within 3 hops, for example **+9 newly bridged nodes**.
- **Undo Merge** removes the link and the note.

Case 1 lists spelling variants of account holders, such as `Rohan Sharma ↔ R. Sharma`.
Case 2 lists real ICIJ duplicates, such as `BIGLAND ENTERPRISES INC. ↔ BIGLAND ENTREPRISES INC.` (+9) and `MOSSFON NOMINEES ↔ MOSSFON NOMINEES LIMITED` (+10).

### 6.5 Daily Cron tab

A reference card for the nightly scan.
It shows the numbers from the last run (4.15M Parquet rows, 444 ms DuckDB scan, 14 alerts, 728 KB `.rl` file) and the 3 terminal commands to:

1. Run the daily scan.
2. Query the case file.
3. Share the case file with an AI assistant over MCP.

There are no buttons on this tab.

### 6.6 Corkboard (graph)

| Color | Meaning |
|---|---|
| Red dot | Flagged account (found by the active lens) |
| Blue-gray dot | Account |
| Gold dot | Officer (Case 2) |
| Green dot | Shell company (Case 2) |
| Purple dot | Intermediary (Case 2) |
| Blue dot | Frozen account |
| Gold line | Money or link on the active result |
| Red dashed line | Red string: shared device, shared IP, or a `SAME_AS` merge |
| Gray dashed line | Cut by a freeze |

- Hover a dot to see its full name and ID.
- Click a dot to open its details in the right panel.
- Drag to move the view, scroll to zoom.
- The 3 buttons at the top-right corner of the board are **Fit graph**, **Zoom in**, and **Zoom out**.

### 6.7 Film Reel (Case 1)

The bar above the board replays the payments in time order.

| Control | What it does |
|---|---|
| **Play / Pause** | Plays the payments one by one. |
| **Step** | Moves forward one timestamp. |
| **Reset to full graph** | Shows all payments again. |
| Slider | Jump to any point in time. |
| Readout | Time, total money moved so far, and step number (for example `3/4`). |

The bar shows only when the board has payments with timestamps.

### 6.8 Cypher X-Ray drawer

The dark drawer below the board shows:

- The exact query behind what you see (on the left, editable).
- The raw results, first 12 rows (on the right).
- The time the query took, in milliseconds.

Edit the query and click **Run Cypher** to run your own.
Click the drawer bar, or the **Hide Cypher X-Ray** / **Show Cypher X-Ray** button above the board, to close or open it.

### 6.9 Right panel

- **Node Dossier & Freeze Simulator:** click any dot to see its type and ID.
  For Case 1 accounts it also shows **Counterfactual Freeze Impact (1–3 Hops)**:
  **Downstream accounts cut off**, **Direct transfers cut**, and **Volume halted at this account**.
  Click **Simulate Freezing Account** to freeze it, and **Unfreeze Account** to undo.
  An **IBM GT: LAUNDERING** tag means the IBM benchmark labels this account as laundering.
- **Top 5 Keystone Mules (Case 1):** the flagged accounts whose freeze would cut off the most accounts within 3 hops, then the most money.
  Click one to show it on the board.
- **Case Overview:** the case name, engine mode, and privacy summary.

## 7. Bring your own CSV

On Case 1, open the **Lenses** tab and scroll to **Bring Your Own Transactions**.

- **Upload CSV**: pick a file, or drag and drop it on the box.
- **Sample CSV**: load a ready-made example with a smurfing hub, a pass-through chain, a wash loop, and normal payments.
- Download icon: save that sample as `redstring-sample-transactions.csv` so you can see the format.
- **IBM Slice**: go back to the built-in data (shows after you load a CSV).

**Format**

| Column | Required | Example | Notes |
|---|---|---|---|
| `from_id` | Yes | `HUB-77` | Sender account ID. Must differ from `to_id`. |
| `to_id` | Yes | `MULE-A` | Receiver account ID. |
| `amount` | Yes | `9400` | Positive number. `$`, commas, and spaces are ignored. |
| `ts` | Yes | `2026-12-01T08:15:00Z` | Date string, epoch seconds, or epoch milliseconds. |
| `holder_from` | No | `Rahul Sharma` | Sender name. Used by the **Merger** tab. |
| `holder_to` | No | `R. Sharma` | Receiver name. |
| `currency` | No | `USD` | |
| `payment_format` | No | `IMPS` | |

```csv
from_id,to_id,amount,ts,holder_from,holder_to,currency,payment_format
V-101,HUB-77,4800.00,2026-12-01T08:00:00.000Z,Sunita Rao,Rahul Sharma,USD,UPI
HUB-77,MULE-A,9400.00,2026-12-01T08:15:00.000Z,Rahul Sharma,R. Sharma,USD,IMPS
```

Rules:

- Header names are not case-sensitive.
- Maximum 20,000 rows.
- If a row is wrong, RedString shows up to 5 error messages with line numbers and does not load the file.
- The file is read only in your browser.

## 8. Command line (CLI)

Install Relate:

```bash
curl -sSfL https://relatedb.ai/install.sh | bash
```

Run these from the repository root.

```bash
# Run the nightly scan: Parquet -> .rl case file + SAR vault + digest (needs: pip install duckdb)
python3 scripts/daily_mule_scan.py
python3 scripts/daily_mule_scan.py --date 2022-09-05 --window-hours 72

# Check every artifact (expect: ALL CHECKS PASSED)
python3 scripts/verify_all.py

# Show the daily alerts in the case file
relate --read-only -d data/cases/mule_daily_case.rl \
  "MATCH (j:Judgment)-[:DECIDED]->(a:Account) RETURN j.id, j.status, a.id, a.holder_name ORDER BY j.id LIMIT 15"

# Where does money from MULE-HUB1 land in 2 to 5 hops?
relate --read-only -d data/cases/mule_daily_case.rl \
  "MATCH p = (src:Account {id: 'MULE-HUB1'})-[:SENT]->{2,5}(dst:Account) RETURN DISTINCT dst.id AS reached, length(p) AS hops ORDER BY hops"

# Top offshore intermediaries in the real ICIJ slice
relate --read-only -d data/cases/icij_offshore_case.rl \
  "MATCH (i:Intermediary)-[:INTERMEDIARY_OF]->(e:Entity) RETURN i.name AS intermediary, count(e) AS entities ORDER BY entities DESC LIMIT 5"
```

The scan writes `data/cases/mule_daily_case.rl`, `data/cases/daily_digest.md`, the `data/cases/sar-vault/` notes, and the browser data `web/public/data/mule_case.json`.
The IBM data covers 2022-09-01 to 2022-09-14.
Use `--window-hours` 10 or more to keep the synthetic test rings.
A GitHub Actions job (`.github/workflows/daily-mule-scan.yml`) runs the scan every day at 02:00 UTC.

## 9. Connect an AI assistant (MCP)

Relate has a built-in MCP server.
It lets Claude Desktop, Cursor, or another MCP client read a case file on your computer.
`--read-only` makes sure the assistant cannot change the file.

```bash
# stdio (the client starts Relate itself)
relate serve --read-only --database data/cases/mule_daily_case.rl --mcp stdio

# HTTP on http://127.0.0.1:7475/mcp
scripts/start_mcp.sh                                    # mule case
scripts/start_mcp.sh data/cases/icij_offshore_case.rl   # ICIJ case
```

Client configuration and example prompts are in [`mcp-guide.md`](mcp-guide.md).

## 10. FAQ

**Does my data leave my computer?**
No.
The database runs inside your browser tab (RelateDB WASM).
CSV files are read in the browser and are never uploaded.

**Is the data real?**
Case 2 is 100% real public ICIJ data.
Case 1 payments come from IBM AMLworld, a simulated benchmark with laundering labels.
The device, IP, and name-variant links in Case 1 are synthetic and marked `synthetic: true`.

**The board is empty. What do I do?**
Click a lens on the **Lenses** tab.
If the lens count is `0`, it has no results in this case.
The **Entity-Resolved Bridges (:SAME_AS)** lens is empty until you merge a pair.

**I made many changes. How do I start over?**
Click the case button in the top bar again (or **Reset Clean Ring** in the Evasion Lab).
This reloads the case and removes your freezes, merges, and tricks.

**Why is the Evasion Lab not available?**
It works only on Case 1 with the built-in IBM data.
On Case 2, click **Switch to Fintech Mule Case**.
After a CSV upload, click **Reload IBM Slice**.

**Why do I not see the Film Reel?**
It shows only on Case 1, when the board has payments with timestamps.

**Why is recall low in the benchmark?**
Each detector looks for one specific pattern and is tuned for few false alarms.
Precision is high; recall is the honest gap.

**Why do some numbers differ between the explainer page and the app?**
Stages 2 and 4 of the explainer are simplified toys.
The app shows the real numbers.

**Does being in the ICIJ data mean someone did something wrong?**
No.
Presence in the ICIJ Offshore Leaks data does not mean wrongdoing.
