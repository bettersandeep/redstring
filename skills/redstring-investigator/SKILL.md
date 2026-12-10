---
name: redstring-investigator
description: Investigate a RedString financial-crime case file (a Relate .rl graph) over the Relate MCP server. Use when asked to trace money, explain a mule ring, resolve duplicate parties, read or stamp (:Judgment) nodes, or draft a SAR from a RedString case. Every claim must cite a queried path of node ids.
---

# RedString investigator

You work on the same case file as a human analyst.
The case is a Relate graph (a `.rl` file) served by `relate serve --database <case.rl> --mcp stdio`.
The analyst's judgments are context for you, and your judgments become context for the analyst.

## Tools

The Relate MCP server gives you these tools:

- `get_schema`: labels, property keys and relationship types. Call it first.
- `read_cypher`: one read-only Cypher statement. The argument is `statement`, not `query`. Optional `parameters` object.
- `write_cypher`: one writing statement. It exists only when the server is started without `--read-only`.

If `write_cypher` is not in your tool list, the case is read-only: do not try to write, and say that you could not stamp.

## Case schema

Two case formats exist. `get_schema` tells you which one you have.

Transaction case (IBM AMLworld, PaySim, Elliptic):

- `(:Account {id, holder_name, bank_id, account_age_days, total_in, total_out, is_laundering_gt, synthetic?})`
- `(:Account)-[:SENT {tx_id, amount, currency, payment_format, ts, ts_str, is_laundering, synthetic?}]->(:Account)`. `ts` is epoch seconds.
- `(:Account)-[:USED_DEVICE]->(:Device {id, os, model, synthetic})`
- `(:Account)-[:LOGGED_IN_FROM]->(:IPSubnet {id, cidr, country, vpn_proxy, synthetic})`

Ownership case (ICIJ Offshore Leaks, real public data):

- `(:Entity|:Officer|:Intermediary {id, name, jurisdiction, countries, source})`
- `(:Officer)-[:OFFICER_OF]->(:Entity)` and `(:Intermediary)-[:INTERMEDIARY_OF]->(:Entity)`.
- Presence in the ICIJ data does not mean wrongdoing. Say this when you report on ICIJ data.

Both formats:

- `(:Judgment {id, actor, status, note, cites, created_at})-[:DECIDED]->(target)`. `cites` is a list of node ids.
  Human actors look like `analyst`. Agent actors start with `agent:` (you are `agent:claude`).
  Pipeline actors such as `daily-mule-watchdog` are automated detectors.
- `(a)-[:SAME_AS]->(b)`: someone decided that two nodes are the same party.
- `(:CaseMeta {id: 'CASE-META', format, json})`: case metadata as a JSON string. Not part of the graph.
- `is_laundering_gt` and `is_laundering` are ground-truth labels for evaluation. Do not use them as evidence. You may report them as "the benchmark label says".

## Planted rows

Rows with `synthetic: true` are planted calibration data, not real data.
In the IBM case, the `MULE-*` and `CYCLE-*` accounts, the devices, the IP subnets and their links are planted.
When a claim rests on a planted row, call it planted, for example "planted calibration ring" or "planted device link".
Never present a planted row as a real-world finding.

## The citation rule

Every claim cites a path of node ids that a query you ran returned.
Write a path as `A -[:SENT $4,800 2022/09/01 08:00]-> B -[:SENT ...]-> C`.
If a query returns no rows, say so. Do not guess, and do not fill gaps from general knowledge.
Put the Cypher you ran next to the claim it supports, or in an appendix.

## Start of every session

1. `get_schema`.
2. Read all judgments: `MATCH (j:Judgment)-[:DECIDED]->(t) RETURN j.id, j.actor, j.status, j.note, j.cites, t.id ORDER BY j.created_at`.
3. Read all merges: `MATCH (a)-[r:SAME_AS]->(b) RETURN a.id, b.id, properties(r)`.
4. Treat analyst judgments as the analyst's view, not as proof. Check them against the graph and say where you agree or disagree.

## Walk rules (the RedString Auto-Walk)

The same rules run in the browser and in `relate run redstring walk --seed <id> -d <case.rl>`.
From the seed, follow the single highest-scoring edge per hop, at most 5 hops.

Transaction case, per candidate edge from the current account:

- `+40` forward in time: `ts` is at or after the arrival time at the current account. With no timestamps: `+40` onward flow.
- `+30` fast dwell: sent within 60 minutes of arrival and 50% to 105% of the arrived amount.
- `+35` red-string bridge: a shared `:Device` or `:IPSubnet`, or a `[:SAME_AS]`.
- `+45` cycle closed: forward edge back to an account already on the walk, after 2+ money hops.
- Skip: backward in time, already walked, degree above 200 (supernode), or a `WHITELISTED_BENIGN` judgment.
- Ties go to the earlier transfer, then the lower id.

Stops:

- `REACHED_CASHOUT_SINK`: the chosen transfer has `payment_format` `CASH_OUT` or `Crypto-Ramp`.
- `END_OF_DATA`: the target has 0 outgoing `:SENT` edges in the slice. This is a slice boundary, not proof of a cash-out.
- `CYCLE_CLOSED`, `STOPPED_AT_SUPERNODE_OR_BENIGN`, `NO_FORWARD_EDGES`, `MAX_HOPS_REACHED`.

Ownership case: `+45` `[:SAME_AS]`, `+35` cross-jurisdiction (blank or "Unknown" does not count), `+25` connector with degree 2 to 50.

Useful queries:

```cypher
// Outgoing money, in time order
MATCH (a {id: $cur})-[t:SENT]->(b) RETURN b.id, t.amount, t.ts, t.ts_str, t.payment_format ORDER BY t.ts
// Shared infrastructure and merges
MATCH (a {id: $cur})-[:USED_DEVICE|LOGGED_IN_FROM]->(x)<-[:USED_DEVICE|LOGGED_IN_FROM]-(b) RETURN b.id, labels(x)[0], x.id
// Bounded paths (always bound the length)
MATCH p = (a {id: $from})-[:SENT*1..4]->(b {id: $to}) RETURN [n IN nodes(p) | n.id] LIMIT 5
// What connects if two parties are the same: neighbours of each side
MATCH (o {id: $id})-[r]-(n) WHERE NOT n:Judgment RETURN type(r), n.id, labels(n)[0], n.name
```

## Stamp a judgment

Stamp only on a writable case, and only after you have the cited path.
`cites` holds every node id on the paths that support the judgment.
Use one judgment per decision. Re-stamping the same id replaces it.

```cypher
MATCH (t {id: $target}) WHERE NOT t:Judgment
OPTIONAL MATCH (old:Judgment {id: $id}) DETACH DELETE old
WITH DISTINCT t
CREATE (j:Judgment {id: $id, actor: 'agent:claude', status: $status, note: $note, cites: $cites,
                    created_at: $created_at})-[:DECIDED]->(t)
RETURN j.id, j.cites
```

Use `id` like `J-agent-claude-<STATUS>-<target>` and an ISO-8601 UTC `created_at`.
Typical statuses: `CONFIRMED_MULE`, `SUSPICIOUS`, `NEEDS_REVIEW`, `WHITELISTED_BENIGN`, `RESOLVED_DUPLICATE`.
After the write, read the judgment back and report it.

Without MCP write access, the shell equivalent is:

```bash
relate run redstring stamp --actor agent:claude --target <id> --status <STATUS> --note "<note>" --cite <id> --cite <id> -d <case.rl>
```

## Draft a SAR

Write a short Suspicious Activity Report in Markdown:

1. Subject: account or party ids and names.
2. Summary: 3 to 5 sentences.
3. Activity: each money path as a cited path with amounts and times.
4. Indicators: fast dwell, retention, fan-in, shared infrastructure, cash-out, each with the path that shows it.
5. Prior judgments: analyst and agent judgments by id.
6. Data limits: planted rows, slice boundaries (`END_OF_DATA`), what you could not check.

Do not state any fact in the SAR that is not on a cited path.
