# redstring (Relate extension)

RedString as a Relate command extension, scaffolded with `relate extension init redstring --lang py`.
The package is `extension.json` (the manifest) plus `redstring.py` (generated MCP glue, then the RedString actions).
Standard library only.

## Install

```bash
relate extension check relate-extension/redstring
relate extension install redstring --from relate-extension/redstring
```

## Actions

```bash
# Auto-Walk: the same rules, Cypher and scores as runGraphWalk in web/src/relateEngine.ts
relate run redstring walk --seed MULE-V01 -d data/cases/mule_daily_case.rl
relate run redstring walk --seed MULE-V01 --json -d data/cases/mule_daily_case.rl          # WalkResult JSON on stdout
relate run redstring walk --seed MULE-V01 --out ledger.txt -d data/cases/mule_daily_case.rl # multi-line text ledger

# Stamp an analyst or agent judgment: (:Judgment {id, actor, status, note, cites, created_at})-[:DECIDED]->(target)
relate run redstring stamp --actor analyst --target MULE-HUB1 --status CONFIRMED_MULE \
  --note "Fan-in hub" --cite MULE-V01 --cite MULE-L2A -d case.rl
relate run redstring stamp --actor analyst --target MULE-HUB1 --status RESOLVED_DUPLICATE --same-as MULE-L2B -d case.rl

# Seed-to-Case: runs scripts/extract_case.py and loads the case into the store (run from the repo root, or pass --repo)
relate run redstring extract --seed 800058B80 -d new_case.rl
```

`relate run` prints one summary line, so the multi-line walk ledger goes to `--out`.
`stamp` refuses cited ids that are not in the store.
Re-stamping the same actor, status and target replaces the old judgment.

## Parity with the browser

`relate-extension/parity.check.ts` walks 25 seeds on each of the mule, ICIJ, PaySim and Elliptic bundles in the browser engine and with `relate run redstring walk`, and asserts the same path, scores, reasons, stop and summary:

```bash
cd web && npx esbuild ../relate-extension/parity.check.ts --bundle --platform=node --format=esm \
  --outfile=/tmp/rs-parity.mjs --log-level=warning && node /tmp/rs-parity.mjs
```
