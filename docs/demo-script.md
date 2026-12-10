# Demo video script (1:55)

Rules: at most 2 minutes, public, no login (Devpost rules section 4).
Target length: 1:55.
Use only the live URL: https://redstring-liart.vercel.app.
Record at 1920x1080 with browser zoom at 125% so labels read.

<!-- TODO(sandeep): beat 3 needs the Bridge Atlas dataset in the picker (phase1/first-30s, in progress). Check the exact picker label and Merger row text before recording. -->

## Before you record

- Open the live URL in a fresh Chrome profile, so the Quick Guide opens and no saved workspace exists.
- Terminal 1: a folder with a writable copy of the IBM case, the `redstring-investigator` skill and `mcp.json`, set up as in `docs/mcp-session.md` (Reproduce, session B), with the analyst stamps already applied.
- Terminal 2: `icij_full.rl` from the release `data-icij-full-v1`, and the `relate` CLI on the path.
- Terminal font size 20 or larger.

## Script with voiceover

| Time | On screen (exact actions) | Voiceover |
|---|---|---|
| 0:00-0:06 | Live URL loads. Quick Guide card is open. | "A victim reports a fraud. The money already moved through four accounts. Each one looks normal on its own." |
| 0:06-0:20 | Click **Run the 60-second case**. The **Evasion** tab applies the smurf split and the 45-min delay. Hold on the table: both flat rules flip to **MISSED**, every graph check stays **CAUGHT**. | "This is a ring we planted in IBM's simulated bank data, to show the mechanism. The launderer splits the money and waits. The flat bank rules miss it. The graph checks still catch it." |
| 0:20-0:38 | The script selects `MULE-HUB1` and plays **Auto-Walk** on the board. Point the cursor at the per-hop rule scores, then at `REACHED_CASHOUT_SINK` on `MULE-CASH`. | "Relate runs inside the browser tab. No server, no key. Auto-Walk follows the most suspicious real edge, one Cypher query per hop: fast dwell, shared device, forward in time. It ends at the crypto cash-out." |
| 0:38-1:02 | Dataset picker: **Bridge Atlas**. In **01 Search**, type `quantock`: two `QUANTOCK LIMITED` records, one Panama Papers, one Pandora Papers. **02 Find Connection** `10076801` to `240024102`: **No connection**, two islands. **Merger** tab: the QUANTOCK pair, then **Merge (:SAME_AS)**. Find Connection again: **1 hop**, one network. Caption: "Full graph: 3-hop reach 1,824 to 13,789 nodes". | "Now real data. The full ICIJ Offshore Leaks. Same company name, same 1997 incorporation date, same linked person, in two leaks that ICIJ never linked. Two islands. One reversible SAME_AS edge, and they become one network." |
| 1:02-1:22 | Terminal 1: the `claude -p ... --mcp-config mcp.json` command from `docs/mcp-session.md`, then the output scrolling (caption: "Recorded session, sped up"). Pause on 3 lines: the analyst's judgments read back; "`MULE-HUB1` and every other `MULE-*` account are a planted calibration ring"; "`DEV-HERDER-01` supports common control, but not that these are one person". Then the `write_cypher` stamp read back with 11 cites. | "Now I hand the same case file to an AI agent over Relate's built-in MCP server. Claude reads my judgments. It agrees on the hub, says the ring is planted, and disputes my merge: a shared device is not one identity. Then it writes its own judgment back, with every node it cites." |
| 1:22-1:36 | Browser: Dataset picker, **Open Real Agent Session (Claude over MCP)**. Click `MULE-HUB1`. Dossier **Judgments**: the analyst's two and the agent's, with the **AGENT** tag. Click the agent's cited ids: the path draws on the board. | "Back in the browser, the analyst sees the agent's judgment next to their own, and the exact path it rests on. One case file, two investigators." |
| 1:36-1:50 | Terminal 2: `relate --read-only -d icij_full.rl "MATCH (n) RETURN count(n)"` returns `2016521`. Then a card: "2,016,521 nodes, 3,339,264 relationships, one 160 MB Relate file. 749 strong spelling bridges, 498 across leaks. Hand check: 46 of 50 likely the same party, 0 likely different." | "And at full scale: all of Offshore Leaks in one Relate file. 749 strong spelling bridges between networks ICIJ left apart. We checked 50 by hand: 46 look like the same party, none look different." |
| 1:50-1:55 | End card: logo, "redstring-liart.vercel.app", "github.com/bettersandeep/redstring", "Built on Relate". | "RedString. Follow the red string." |

Say "planted" out loud at 0:06 and let the **PLANTED CALIBRATION RING** tag show on screen.

## Captions-only variant

Same screen actions and timing; no voice.
Each caption shows for the whole beat, bottom third, two lines at most.

| Time | Caption |
|---|---|
| 0:00-0:06 | A fraud moves through four accounts. Each looks normal alone. |
| 0:06-0:20 | Planted test ring in simulated IBM bank data. The launderer splits and delays: flat rules MISSED, graph CAUGHT. |
| 0:20-0:38 | Relate runs in the browser. No server, no key. Auto-Walk: one Cypher query per hop, to the cash-out. |
| 0:38-1:02 | Real ICIJ data. QUANTOCK LIMITED in Panama Papers and Pandora Papers: no path. One SAME_AS edge: 1 hop. |
| 1:02-1:22 | Same case file, Claude over Relate MCP (recorded, sped up). It reads the analyst, disputes the merge, writes its own judgment. |
| 1:22-1:36 | The analyst sees the agent's judgment and its cited path. One case file, two investigators. |
| 1:36-1:50 | Full Offshore Leaks in one Relate file: 2,016,521 nodes. 749 strong bridges, 498 across leaks. 46 of 50 hand-checked likely same party, 0 different. |
| 1:50-1:55 | RedString. redstring-liart.vercel.app. Built on Relate. |

## Number sources

- Evasion A/B: `web/src/walk.check.ts`.
- Auto-Walk path and stop reason: `relate run redstring walk --seed MULE-V01` and `web/src/walk.check.ts`.
- QUANTOCK bridge and reach 1,824 to 13,789: `data/findings/spelling-bridges.md` (top 25, row 23), re-run on a copy of `icij_full.rl`.
- Agent lines and 11 cites: `docs/mcp-session.md`.
- Full ICIJ counts, 749, 498, 46 of 50: `data/findings/spelling-bridges.md`.
