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

Transaction case (IBM AMLworld, PaySim):

- `(:Account {id, holder_name, bank_id, account_age_days, total_in, total_out, is_laundering_gt, synthetic?})`
- `(:Account)-[:SENT {tx_id, amount, currency, payment_format, ts, ts_str, is_laundering, synthetic?}]->(:Account)`. `ts` is epoch seconds.
- Some cases also have `Account.kind` (for example `member`, `outside_vpa`, `merchant`) and `SENT.status` (for example `Success`, `Failed`).
- `(:Account)-[:USED_DEVICE]->(:Device {id, os, model, synthetic})`
- `(:Account)-[:LOGGED_IN_FROM]->(:IPSubnet {id, cidr, country, vpn_proxy, synthetic})`

Ownership case (ICIJ Offshore Leaks, real public data):

- `(:Entity|:Officer|:Intermediary {id, name, jurisdiction, countries, source})`
- `(:Officer)-[:OFFICER_OF]->(:Entity)` and `(:Intermediary)-[:INTERMEDIARY_OF]->(:Entity)`.
- Presence in the ICIJ data does not mean wrongdoing. Say this when you report on ICIJ data.

Both formats:

- `(:Judgment {id, actor, status, note, cites, created_at})-[:DECIDED]->(target)`. `cites` is a list of node ids.
  Human actors look like `analyst`. Agent actors start with `agent:` (you are `agent:claude`).
  Pipeline actors such as `daily-mule-watchdog` and rule actors such as `rule:convicted-exposure` are automated detectors.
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
2. Count judgments by author: `MATCH (j:Judgment) RETURN j.actor, j.status, count(*) AS n ORDER BY n DESC`.
   Then read the ones written by people and agents: `MATCH (j:Judgment)-[:DECIDED]->(t) WHERE NOT j.actor STARTS WITH 'rule:' RETURN j.id, j.actor, j.status, j.note, j.cites, t.id ORDER BY j.created_at LIMIT 200`.
   Rule stamps (actor `rule:...`, for example one per Convicted Exposure suspect) can number thousands: read them with an `ORDER BY` and a `LIMIT`, never all at once.
3. Read all merges: `MATCH (a)-[r:SAME_AS]->(b) RETURN a.id, b.id, properties(r)`.
4. Treat analyst judgments as the analyst's view, not as proof. Check them against the graph and say where you agree or disagree.

## Walk rules (the RedString Auto-Walk)

The same rules run in the browser and in `relate run redstring walk --seed <id> -d <case.rl>`.
From the seed, follow the single highest-scoring edge per hop, at most 5 hops.

Transaction case, per candidate edge from the current account:

- `+40` forward in time: `ts` is at or after the arrival time at the current account. With no timestamps: `+40` onward flow.
- `+30` fast dwell: sent within 60 minutes of arrival and 50% to 105% of the arrived amount.
- `+25` money moves on: the receiving account sends money on (a successful `:SENT`) within 24 hours after this transfer; with no timestamps, at any time. A transfer with a cash-out `payment_format` gets the same `+25` as cash-out.
- `+35` red-string bridge: a shared `:Device` or `:IPSubnet`, or a `[:SAME_AS]`.
- `+45` cycle closed: forward edge back to an account already on the walk, after 2+ money hops.
- Skip: backward in time, already walked, degree above 200 (supernode), a `WHITELISTED_BENIGN` judgment, or a transfer whose `status` is set and is not `success`, `succeeded` or `completed` (no money moved).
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

## Convicted exposure

Find accounts that deal with convicted accounts.
A convicted account has `is_laundering_gt = true` or a `CONFIRMED_MULE` judgment.
This is the one place where the labels are the seed, so a result is a lead, not evidence.
Report it as "dealt with N accounts that the data labels convicted", and cite the convicted ids.

Parameters, all required:

- `minConvicted`: distinct convicted accounts the candidate dealt with. Start at 2. One convicted account paying a relative many times is not a herder.
- `minTransfers`: transfers with convicted accounts. Start at 3.
- `direction`: `both`, `in` (received from convicted) or `out` (sent to convicted).
- `kind`: an `Account.kind` value, or `''` for every kind.
- `maxCounterparties`: leaves out accounts with more distinct counterparties, such as payment gateways and exchanges. Start at 200.
- `includeFailed`: `false` counts only transfers whose `status` is a success, or that have no `status`.
- `buckets` and `bucket`: start with `buckets: 1, bucket: 0`.
  If Relate refuses the statement with `NestedEvaluationBudgetExceeded` or a "safety limit" error, the graph is too large for one statement.
  Run it again with `buckets: 4` and each `bucket` from 0 to 3, then merge the rows (multiply by 4 again if a bucket is refused).
- `limit`: rows to return per statement.

```cypher
MATCH (u:Account)
WHERE id(u) % $buckets = $bucket AND coalesce(u.is_laundering_gt, false) = false AND ($kind = '' OR u.kind = $kind)
  AND NOT EXISTS { (:Judgment {status: 'CONFIRMED_MULE'})-[:DECIDED]->(u) }
  AND COUNT { (u)-[:SENT]-() } >= CASE WHEN $minConvicted > $minTransfers THEN $minConvicted ELSE $minTransfers END
CALL (u) {
  MATCH (u)-[t:SENT]-(c:Account)
  WHERE c <> u AND (c.is_laundering_gt = true OR EXISTS { (:Judgment {status: 'CONFIRMED_MULE'})-[:DECIDED]->(c) })
    AND ($direction = 'both' OR ($direction = 'in' AND endNode(t) = u) OR ($direction = 'out' AND startNode(t) = u))
    AND ($includeFailed OR t.status IS NULL OR toLower(t.status) IN ['success', 'succeeded', 'completed'])
  RETURN count(DISTINCT c.id) AS convicted, count(t) AS transfers, sum(t.amount) AS amount, collect(DISTINCT c.id) AS convicted_ids
}
WITH u, convicted, transfers, amount, convicted_ids
WHERE convicted >= $minConvicted AND transfers >= $minTransfers
WITH u, convicted, transfers, amount, convicted_ids, size(COLLECT { MATCH (u)-[:SENT]-(x) RETURN DISTINCT x.id }) AS counterparties
WHERE counterparties <= $maxCounterparties
RETURN u.id AS id, labels(u)[0] AS type, coalesce(u.holder_name, u.id) AS label,
       convicted, transfers, amount, counterparties, convicted_ids[0..50] AS convicted_ids
ORDER BY convicted DESC, transfers DESC, id
LIMIT $limit
```

To stamp every match as `SUSPECTED`, run the clear statement once, then the stamp statement once per bucket, with `write_cypher`.
The clear removes the rule's earlier stamps, so stale suspects from other thresholds do not stay.
If a stamp bucket is refused, run the clear again and stamp every bucket again with more buckets.
`$rule` is the thresholds in words, and `$now` is an ISO-8601 UTC time.

```cypher
MATCH (j:Judgment {actor: 'rule:convicted-exposure'})
DETACH DELETE j
RETURN count(*) AS cleared
```

```cypher
MATCH (u:Account)
WHERE id(u) % $buckets = $bucket AND coalesce(u.is_laundering_gt, false) = false AND ($kind = '' OR u.kind = $kind)
  AND NOT EXISTS { (:Judgment {status: 'CONFIRMED_MULE'})-[:DECIDED]->(u) }
  AND COUNT { (u)-[:SENT]-() } >= CASE WHEN $minConvicted > $minTransfers THEN $minConvicted ELSE $minTransfers END
CALL (u) {
  MATCH (u)-[t:SENT]-(c:Account)
  WHERE c <> u AND (c.is_laundering_gt = true OR EXISTS { (:Judgment {status: 'CONFIRMED_MULE'})-[:DECIDED]->(c) })
    AND ($direction = 'both' OR ($direction = 'in' AND endNode(t) = u) OR ($direction = 'out' AND startNode(t) = u))
    AND ($includeFailed OR t.status IS NULL OR toLower(t.status) IN ['success', 'succeeded', 'completed'])
  RETURN count(DISTINCT c.id) AS convicted, count(t) AS transfers, sum(t.amount) AS amount, collect(DISTINCT c.id) AS convicted_ids
}
WITH u, convicted, transfers, amount, convicted_ids
WHERE convicted >= $minConvicted AND transfers >= $minTransfers
WITH u, convicted, transfers, amount, convicted_ids, size(COLLECT { MATCH (u)-[:SENT]-(x) RETURN DISTINCT x.id }) AS counterparties
WHERE counterparties <= $maxCounterparties
CREATE (j:Judgment {id: 'EXPOSURE-' + u.id, actor: 'rule:convicted-exposure', status: 'SUSPECTED',
  note: 'Dealt with ' + toString(convicted) + ' convicted accounts in ' + toString(transfers) + ' transfers. Rule: ' + $rule,
  cites: [u.id] + convicted_ids, convicted: convicted, transfers: transfers, created_at: $now})-[:DECIDED]->(u)
RETURN count(j) AS stamped
```

The shell equivalent, which splits into buckets by itself, is `relate run redstring exposure --min-convicted 2 --min-transfers 3 --direction both --max-counterparties 200 [--kind K] [--include-failed] [--stamp] -d <case.rl>`.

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
