# RedString MCP Guide

Connect Claude Desktop, Cursor, or any MCP client to a RedString case file.
The Relate MCP server exposes `get_schema` and `read_cypher`, plus `write_cypher` when the store is writable.
Both tools that run Cypher take one argument, `statement`, and an optional `parameters` object.

Rule: serve a shared case file with `--read-only`.
An agent writes only to its own copy, and the copy comes back to the analyst through `scripts/rl_to_case.py`.
A recorded session of both modes is in [mcp-session.md](mcp-session.md).

## 1. Start the server

### Option A: stdio (recommended for Claude Desktop and Cursor)

The client starts Relate itself.
No port and no auth token.
`--read-only` makes sure the agent cannot change the case file.

```bash
relate serve --read-only --database /ABS/PATH/redstring/data/cases/mule_daily_case.rl --mcp stdio
```

### Option B: streamable HTTP on port 7475

`scripts/start_mcp.sh` always serves with `--read-only`.

```bash
scripts/start_mcp.sh                                    # data/cases/mule_daily_case.rl
scripts/start_mcp.sh data/cases/icij_offshore_case.rl   # ICIJ offshore case
```

The endpoint is `http://127.0.0.1:7475/mcp`.
It uses basic auth.
User `relate`, token in `<case>.rl.auth-token` (file content is `relate:<token>`).
Relate generates the token on first start and reuses it after restart.
Do not commit `*.auth-token` files.

### Option C: a writable copy, so the agent can stamp judgments

Copy the case first, and never drop `--read-only` on the shared file.

```bash
cp data/cases/mule_daily_case.rl /tmp/agent_case.rl
relate serve --database /tmp/agent_case.rl --mcp stdio      # adds write_cypher
python3 scripts/rl_to_case.py /tmp/agent_case.rl agent_case.json   # back to the browser
```

The agent writes `(:Judgment {id, actor: 'agent:claude', status, note, cites, created_at})-[:DECIDED]->(target)`.
`cites` is the list of node ids on the paths the agent queried.
The browser opens `agent_case.json` with the agent's judgments in the `judgments` array.

## 2. Case files, the extension and the skill

- `python3 scripts/case_to_rl.py case.json case.rl` builds a store from any case bundle the browser opens, judgments included.
- `python3 scripts/rl_to_case.py case.rl case.json` is the reverse. `scripts/verify_all.py` proves the round trip loses nothing.
- `relate extension install redstring --from relate-extension/redstring` adds three actions:
  - `relate run redstring walk --seed MULE-V01 -d case.rl` runs the Auto-Walk rules of the browser (`--json`, or `--out ledger.txt` for the text ledger).
  - `relate run redstring stamp --actor analyst --target MULE-HUB1 --status CONFIRMED_MULE --note "..." --cite MULE-V01 -d case.rl` writes a judgment. `--same-as ID` also writes a `[:SAME_AS]` merge.
  - `relate run redstring extract --seed 800058B80 -d new_case.rl` runs `scripts/extract_case.py` into a new store (run it from the repo root).
- `skills/redstring-investigator/SKILL.md` is a Claude Code skill: case schema, walk rules, the citation rule, planted rows, stamping and SAR drafting.
  Copy it to `.claude/skills/redstring-investigator/` in the folder where you run Claude Code.

## 3. Client configuration

Replace `/ABS/PATH` with the absolute path of your checkout and `~` with your home directory.

### Claude Desktop

Edit `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS), then restart Claude Desktop.

```json
{
  "mcpServers": {
    "redstring-mule": {
      "command": "/Users/YOU/.local/bin/relate",
      "args": ["serve", "--read-only", "--database", "/ABS/PATH/redstring/data/cases/mule_daily_case.rl", "--mcp", "stdio"]
    },
    "redstring-icij": {
      "command": "/Users/YOU/.local/bin/relate",
      "args": ["serve", "--read-only", "--database", "/ABS/PATH/redstring/data/cases/icij_offshore_case.rl", "--mcp", "stdio"]
    }
  }
}
```

### Cursor

Edit `~/.cursor/mcp.json` (global) or `.cursor/mcp.json` (project).

stdio:

```json
{
  "mcpServers": {
    "redstring-mule": {
      "command": "/Users/YOU/.local/bin/relate",
      "args": ["serve", "--read-only", "--database", "/ABS/PATH/redstring/data/cases/mule_daily_case.rl", "--mcp", "stdio"]
    }
  }
}
```

HTTP (with `scripts/start_mcp.sh` running):

```json
{
  "mcpServers": {
    "redstring-mule-http": {
      "url": "http://127.0.0.1:7475/mcp",
      "headers": { "Authorization": "Basic <base64 of relate:TOKEN>" }
    }
  }
}
```

Get the header value with `tr -d '\n' < data/cases/mule_daily_case.rl.auth-token | base64`.

## 4. Investigator prompt pack

Each prompt works with the stdio or HTTP setup.
The IDs below come from the default run (`python3 scripts/daily_mule_scan.py`, window 2022-09-01 +24h).

### Prompt 1: Graph-walking investigation (mule case)

```text
You are a financial-crime investigator with read-only access to a RedString case graph over MCP.
Rules:
1. Call get_schema first. Use only the labels, relationship types, and properties it returns.
2. Find every (:Judgment)-[:DECIDED]->(:Account) pair with read_cypher. List each judgment id, its detectors, and the account id.
3. Start at account MULE-HUB1. Walk SENT relationships up to 3 hops in both directions. Report each hop as (from id) -[tx_id, amount, ts_str]-> (to id).
4. Add shared USED_DEVICE / LOGGED_IN_FROM infrastructure for each account on the path. Say that these links are synthetic (synthetic: true).
5. Cite exact node IDs and (:Judgment) IDs for every claim. If a query returns no rows, say so. Do not guess.
Finish with a 5-line case summary an analyst can paste into a SAR.
```

### Prompt 2: Fuzzy identity and entity resolution

```text
Call get_schema. Then use read_cypher to find Account nodes whose holder_name values are probable spelling variants of the same person
(initials, "LAST, First" order, middle initial), for example "Rahul Sharma", "R. Sharma", "SHARMA, Rahul".
For each cluster: list account ids, bank_id, account_age_days, and any Device or IPSubnet they share.
Rank clusters by total_in + total_out. Cite the (:Judgment) id if one exists for an account in the cluster.
Do not write to the graph.
```

### Prompt 3: Freeze blast radius before escalation

```text
Use read_cypher on the mule case. For each account that has a (:Judgment) with status FLAGGED_FOR_TRIAGE:
1. Count distinct counterparties within 2 SENT hops that have is_laundering_gt = false.
2. Sum the amount of SENT edges from those benign counterparties into the flagged account.
Return a table: account id, judgment id, benign counterparties, benign inflow at risk.
Recommend which accounts to freeze first (highest laundering signal, lowest benign blast radius) and justify each with node IDs.
```

### Prompt 4: Offshore intermediary map (ICIJ case)

```text
Connect to the ICIJ offshore case. Call get_schema first.
Find the 5 Intermediary nodes with the most INTERMEDIARY_OF links to Entity nodes.
For each: intermediary id and name, entity count, and the distinct jurisdiction values of its entities.
Flag any intermediary whose entities span 3 or more jurisdictions.
This is real public data from the ICIJ Offshore Leaks Database. Presence in the data does not mean wrongdoing. Say this in your answer.
```

### Prompt 5: Officer to intermediary beneficial-ownership trail (ICIJ case)

```text
Call get_schema. Then trace (:Officer)-[:OFFICER_OF]->(:Entity)<-[:INTERMEDIARY_OF]-(:Intermediary) paths.
Start with officer id 12177699 (BIGLAND ENTERPRISES INC.) and then the 5 officers with the most entities.
For each path cite officer id, entity id, entity jurisdiction, intermediary id.
Identify intermediaries that connect two or more different officers. These are shared service providers worth a closer look.
Report only facts that the queries return.
```

## 5. Troubleshooting

- `authentication required`: you used the HTTP endpoint without the basic-auth header. Use stdio or add the header.
- `missing string "statement"`: the Cypher tools take `statement`, not `query`.
- Startup error on port 7475: another process holds the port. Stop it, or run `relate serve` with a different `--mcp` port.
- Verify all case files with `python3 scripts/verify_all.py`.
