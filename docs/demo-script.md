# RedString Demo Video Script (2:45)

Target length: 2m45s.
Record at 1920x1080.
Prepare before recording: `cd web && npm run dev` in one terminal, the repo root in a second terminal, and the browser at `http://localhost:5173`.
All numbers below come from the default run (`daily_digest.md`, window 2022-09-01 +24h).

## 0:00-0:20 - The real problem

**Screen:** Title card "RedString", then a slow zoom on the mule graph.

**Voiceover:**
> Every day, fraud victims send money into mule accounts.
> The mules split it, pass it hop by hop, and cash out within the hour.
> Bank rules look at one transaction at a time, so a ring that keeps each transfer small and slow walks right through.
> RedString looks at the shape of the money instead, and it runs fully on your laptop.

## 0:20-0:55 - Browser WASM + Proactive Daily Alerts + Timelapse

**Screen:** Browser workbench, Case 1 loaded. Point at the "0 API keys" and RelateDB WASM labels. Open the Proactive Daily Alerts panel. Play the Timelapse.

**Voiceover:**
> This is RelateDB running as WebAssembly inside the browser tab.
> No server, no API key, no data leaves the machine.
> Last night our watchdog scanned 4.15 million IBM AMLworld transactions from Parquet with DuckDB.
> It loaded the 24-hour window into a Relate case file and ran 4 Cypher 25 detectors.
> 14 accounts were flagged, and each one got a `Judgment` audit node in the graph.
> The timelapse replays the day, and you can watch the ring form transfer by transfer.

**Action:** Open the Cypher X-Ray drawer on one detector for 2 seconds to show the query and `elapsed_ms`.

## 0:55-1:40 - Live Evasion Lab + Freeze Blast Radius

**Screen:** Evasion Lab. Apply mutations one at a time: Split into Smurfs, Insert Extra Mule Hop, Add 45-Min Delay, Swap Burner Device. Keep the Caught/Missed matrix in frame.

**Voiceover:**
> Now let's think like the launderer.
> Split the transfer into smurfs under $9,200: the single-transaction amount rule goes red, FAIL.
> Add a 45-minute delay: the 15-minute velocity rule goes red too, FAIL.
> Insert an extra mule hop and swap to a burner device.
> The Cypher 25 quantified path pattern, `-[:SENT]->{2,5}`, still follows the money. CAUGHT.
> Each mutation is a real Cypher write into the in-browser graph.

**Action:** Click Reset. Click the top Keystone Mule, then Freeze.

**Voiceover:**
> Before we freeze anything, we check the blast radius.
> One click computes every transfer path, counterparty, and dollar cut within 3 hops.
> The keystone list tells the analyst which single freeze breaks the most laundering flow.

## 1:40-2:15 - Real ICIJ Offshore Leaks + Entity-Resolution Merge

**Screen:** Switch to Case 2. Show the ICIJ graph. Open the duplicate-identity panel. Merge `BIGLAND ENTERPRISES INC.` <-> `BIGLAND ENTREPRISES INC.`.

**Voiceover:**
> Case two is 100% real: a slice of the ICIJ Offshore Leaks database, Panama and Pandora Papers.
> 640 real entities, officers, and intermediaries.
> Look at this officer: BIGLAND ENTERPRISES, and BIGLAND ENTREPRISES, spelled wrong in the leak.
> One click on Merge writes a reversible `SAME_AS` edge and a `Judgment` note.
> Plus 9 nodes snap together. Two islands become one ownership network.

**Action (if time allows):** Merge `MOSSFON NOMINEES` <-> `MOSSFON NOMINEES LIMITED` and point at the "+10 newly bridged nodes" badge. Click Undo once to show it is reversible.

## 2:15-2:45 - CLI + Markdown Vault + MCP + call to action

**Screen:** Terminal. Run:

```bash
python3 scripts/verify_all.py
```

Show `ALL CHECKS PASSED`. Then open `data/cases/sar-vault/Judgment/JDG-MULE-HUB1.md` in an editor or Obsidian. Then show the MCP command:

```bash
relate serve --read-only --database data/cases/mule_daily_case.rl --mcp stdio
```

**Voiceover:**
> Everything you saw is also on disk.
> One script verifies both case files and the Markdown Vault.
> Every flagged account becomes a readable SAR file that Relate still queries as a graph.
> And Relate's built-in MCP gives Claude or Cursor read-only access to the case, locally.
> RedString: follow the red string, not the single transaction.
> The code and the live demo link are below.

**End card:** RedString logo, repo URL, live demo URL, "Built on RelateDB".

## Recording checklist

- [ ] Browser zoom at 100%, dev tools closed, no personal bookmarks visible.
- [ ] Case 1 loaded and Evasion Lab reset before take.
- [ ] `python3 scripts/verify_all.py` passes before recording.
- [ ] Final cut is at or under 3:00.
