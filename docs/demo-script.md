# RedString Demo Video Script (2:45)

Target length: 2m45s.
Record at 1920x1080.
Prepare before recording: `cd web && npm run dev` in one terminal, the repo root in a second terminal, and the browser at `http://localhost:5173` with the Guide card closed.
All numbers below come from the current data bundles, `data/cases/daily_digest.md`, and `data/cases/blind_digest.md`.

## 0:00-0:15 - The problem

**Screen:** Title card "RedString", then the empty editorial board with the **Dataset** picker in focus.

**Voiceover:**
> Fraud money moves through chains of accounts, and every single account looks normal on its own.
> Bank rules check one transaction at a time, so a ring that keeps each step small walks right through.
> RedString is a universal graph investigator: it follows the links instead, and it runs fully in this browser tab.

## 0:15-0:50 - IBM AMLworld: Pattern Finder, SHORTEST 1, Expand +1 Hop

**Screen:** **IBM AMLworld (Banks)** loaded. Point at the green `nodes · edges · ms` badge.

**Action:** On **Explore**, click **Pass-Through** under **03 Pattern Finder**. Drag **Max Hop Delay** from `≤ 60 min` to `≤ 15 min`; the list re-runs live.

**Voiceover:**
> This is RelateDB running as WebAssembly. No server, no API key.
> The board starts empty. Nothing runs until I ask.
> Pass-Through finds accounts that forward most of what they receive. Every slider is a Cypher parameter, not a hard-coded rule.
> These rows are a calibration ring we planted, and the app tags them as planted, so they never count as a finding.

**Action:** Under **02 Find Connection**, type `MULE-V01` and `MULE-CASH`, click **Trace Path**. Then click `MULE-HUB1` on the board and click **Expand +1 Hop** twice.

**Voiceover:**
> One `SHORTEST 1` query traces the victim to the cash-out in 4 hops, and the chain turns ink-black.
> Expand +1 Hop walks outward one ring of neighbors at a time.

## 0:50-1:20 - Switch datasets: PaySim, then real Bitcoin

**Action:** In the picker, choose **PaySim (Mobile Money)**. Click **Hubs**. Point at the result line **"12 of 25 real rows labelled illicit"**.

**Voiceover:**
> Same investigator, a different world: 6.36 million PaySim mobile-money rows, sliced to 1,092 transfers.
> Hubs at 5 or more counterparties: 12 of the top 25 carry a fraud label. Labels are only shown after the search, never used by it.

**Action:** Choose **Elliptic (Real Bitcoin)**. Click **Hubs**, click the top hub, click **Expand +1 Hop**.

**Voiceover:**
> Now 100% real Bitcoin transactions from the Elliptic dataset.
> Here only 1 of 5 hubs is labelled illicit, and we show that number as it is.
> Elliptic has no timestamps, so RedString turns off every time-based signal and the Film Reel here.

## 1:20-1:50 - Evasion Lab A/B

**Action:** Click the **Evasion** tab, click **Switch to IBM AMLworld**. Show the clean table: every check CAUGHT. Click the 4 mutations in order. Keep the CAUGHT / MISSED table in frame. Click **Tighten Cypher Rule**.

**Voiceover:**
> Now I play the launderer against our planted ring. Each button is a real Cypher write into the in-browser graph.
> Split into smurfs under $9,200: the flat amount rule goes MISSED.
> Add a 45-minute delay: the 15-minute velocity rule goes MISSED too.
> Add a ghost mule hop and a burner phone. The graph checks still follow the money: they sum what each mule receives and sends on, so no split hides it.
> Tighten Cypher Rule patches the 2 flat rules: a 2-hour velocity window and a 24-hour anti-structuring sum.

## 1:50-2:15 - ICIJ real shells: BIGLAND entity merge (+9 nodes)

**Action:** Choose **ICIJ Offshore (Real Shells)**. On **Explore**, trace `12175695` to `12175731`: **"No connection within 6 hops"**. Open **Merger**, click **Merge (:SAME_AS)** on **BIGLAND ENTERPRISES INC. = BIGLAND ENTREPRISES INC.** Point at **+9 newly bridged nodes**. Go back to **Explore** and click **Trace Path** again: 1 hop.

**Voiceover:**
> Real ICIJ Offshore Leaks data: Panama and Pandora Papers.
> These 2 officers look like strangers: no path within 6 hops.
> But one is spelled "ENTREPRISES". One click writes a reversible `SAME_AS` edge and a Judgment audit note.
> Plus 9 nodes snap together, and the path now exists.

## 2:15-2:45 - Pipeline: verify_all.py, Markdown Vault SAR, MCP, honest blind run

**Screen:** Terminal. Run:

```bash
python3 scripts/verify_all.py
```

Show `ALL CHECKS PASSED`. Then open `data/cases/sar-vault/Judgment/JDG-MULE-HUB1.md` in an editor or Obsidian. Then show:

```bash
relate serve --read-only --database data/cases/mule_daily_case.rl --mcp stdio
```

Flash `data/cases/blind_digest.md` on the evaluation table for 2 seconds.

**Voiceover:**
> Everything is also on disk. One DuckDB command scans 4.15 million Parquet rows into one portable `.rl` case.
> One script checks 5 artifacts: the case files, the blind scan, the extracted case, and the Markdown Vault, where every flagged account is a readable SAR file that Relate still queries as a graph.
> Relate's built-in MCP gives Claude or Cursor read-only access, locally.
> And we ran it blind, with labels held out: on that day, 0 of 12 HIGH flags were labelled laundering. We publish that.
> RedString: follow the red string, not the single transaction.

**End card:** RedString logo, repo URL, live demo URL, "Built on RelateDB".

## Recording checklist

- [ ] Browser zoom at 100%, dev tools closed, no personal bookmarks visible.
- [ ] Guide card dismissed, Cypher X-Ray collapsed, IBM AMLworld loaded before the take.
- [ ] `python3 scripts/verify_all.py` passes before recording.
- [ ] Final cut is at or under 3:00.
