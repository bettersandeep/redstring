import init, { RelateDb } from '@relate/relate-wasm';

interface Envelope {
  columns: string[];
  rows: Array<Record<string, unknown>>;
  stats: Record<string, unknown>;
  error: string | null;
  elapsed_ms?: number;
}

export type DatasetKey = 'ibm' | 'paysim' | 'elliptic' | 'icij' | 'custom' | 'case';

export interface QueryRun {
  label: string;
  cypher: string;
  elapsedMs: number;
  rows: Array<Record<string, unknown>>;
  error: string | null;
}

export interface GraphNode {
  id: string;
  label: string;
  fullLabel?: string;
  type: string;
  subtitle?: string;
  flagged?: boolean;
  frozen?: boolean;
  groundTruth?: boolean;
  meta?: Record<string, unknown>;
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  type: string;
  label?: string;
  isRedString?: boolean;
  highlighted?: boolean;
  severed?: boolean;
  ts?: number;
  tsStr?: string;
  amount?: number;
  meta?: Record<string, unknown>;
}

export interface DuplicateCandidate {
  id: string;
  aId: string;
  aName: string;
  bId: string;
  bName: string;
  reason: string;
  merged: boolean;
  unlock?: MergeUnlock;
}

/** Bounded 3-hop reach of each side of a merge pair, measured before and after [:SAME_AS]. */
export interface MergeUnlock {
  reachABefore: number;
  reachAAfter: number;
  reachBBefore: number;
  reachBAfter: number;
}

export interface EvasionResult {
  id: string;
  title: string;
  kind: 'flat' | 'graph';
  hits: number;
  status: 'caught' | 'missed' | 'na';
  tightened: boolean;
  note: string;
}

export interface FreezeBlast {
  downstreamAccounts: number;
  directTransfersCut: number;
  volumeHalted: number;
}

export type PatternMode = 'passthrough' | 'hubs' | 'cycles';

export interface PatternParams {
  minPassPct: number;
  maxDelayMin: number;
  minConnections: number;
  maxLoopHops: number;
  loopWindowMin: number;
}

export interface PatternRow {
  id: string;
  label: string;
  type: string;
  metric: string;
  detail: string;
  groundTruth: boolean;
}

export interface NodeHit {
  id: string;
  label: string;
  type: string;
  groundTruth: boolean;
}

export type RiskTier = 'HIGH' | 'MEDIUM' | 'LOW' | 'BENIGN';
export type FeedbackStatus = 'CONFIRMED_MULE' | 'WHITELISTED_BENIGN';

export interface AccountRiskRow {
  id: string;
  holder: string;
  score: number;
  tier: RiskTier;
  reasons: string[];
  feedback: FeedbackStatus | null;
  groundTruth: boolean;
}

/** Label-free per-account signals. `gt` is returned for display only, never read by the scorer. */
const RISK_SIGNALS_CYPHER = `MATCH (a:Account)
OPTIONAL MATCH (a)<-[i:SENT]-(src:Account)
WITH a, coalesce(sum(i.amount), 0) AS total_in, count(DISTINCT src) AS senders
OPTIONAL MATCH (a)-[o:SENT]->(dst:Account)
WITH a, total_in, senders, coalesce(sum(o.amount), 0) AS total_out, count(DISTINCT dst) AS receivers
OPTIONAL MATCH (j:Judgment {actor: 'analyst-feedback'})-[:DECIDED]->(a)
OPTIONAL MATCH (a)-[:SENT]-(n:Account) WHERE n.id <> a.id
RETURN a.id AS id, coalesce(a.holder_name, a.id) AS holder, a.is_laundering_gt = true AS gt,
  total_in > 0 AND total_out >= total_in * 0.75 AND total_out <= total_in * 1.05 AS passthrough,
  EXISTS { MATCH (s:Account)-[t1:SENT]->(a)-[t2:SENT]->(d:Account)
           WHERE s.id <> d.id AND t2.ts >= t1.ts AND (t2.ts - t1.ts) <= 3600 } AS relay,
  senders >= 3 OR receivers >= 3 AS burst,
  EXISTS { MATCH (a)-[:SENT]->(b:Account)-[:SENT]->(a) WHERE b.id <> a.id }
    OR EXISTS { MATCH (a)-[:SENT]->(b:Account)-[:SENT]->(c:Account)-[:SENT]->(a)
                WHERE b.id <> a.id AND c.id <> a.id AND b.id <> c.id }
    OR EXISTS { MATCH (a)-[:SENT]->(b:Account)-[:SENT]->(c:Account)-[:SENT]->(d:Account)-[:SENT]->(a)
                WHERE b.id <> a.id AND c.id <> a.id AND d.id <> a.id
                  AND b.id <> c.id AND c.id <> d.id AND b.id <> d.id } AS circular,
  EXISTS { MATCH (a)-[:USED_DEVICE|LOGGED_IN_FROM]->()<-[:USED_DEVICE|LOGGED_IN_FROM]-(o:Account)
           WHERE o.id <> a.id } AS shared_infra,
  head(collect(DISTINCT j.status)) AS feedback,
  collect(DISTINCT n.id) AS neighbors`;

const RISK_WEIGHTS: Array<[signal: string, points: number, reason: string]> = [
  ['passthrough', 30, 'Pass-through ratio'],
  ['relay', 25, 'Fast relay <60m'],
  ['burst', 20, 'Fan-in/out burst'],
  ['circular', 25, 'Circular flow'],
  ['shared_infra', 20, 'Shared infra'],
];

const PROPAGATION_REASON = '2-hop risk propagation';

const tierFor = (score: number): RiskTier =>
  score >= 60 ? 'HIGH' : score >= 35 ? 'MEDIUM' : score > 0 ? 'LOW' : 'BENIGN';

export interface TxRow {
  from_id: string;
  to_id: string;
  amount: number;
  ts: number;
  holder_from?: string;
  holder_to?: string;
  currency?: string;
  payment_format?: string;
}

const REACH_CYPHER = `MATCH (a {id: $aId})
OPTIONAL MATCH (a)-[*1..3]-(n) WHERE NOT n:Judgment
WITH count(DISTINCT n) AS reach_a
MATCH (b {id: $bId})
OPTIONAL MATCH (b)-[*1..3]-(m) WHERE NOT m:Judgment
RETURN reach_a, count(DISTINCT m) AS reach_b`;

const num = (v: unknown): number => Number(v ?? 0) || 0;

/** Label / relationship type from bundle data, made safe to splice into Cypher. */
const ident = (v: unknown, fallback: string): string => String(v ?? '').replace(/[^A-Za-z0-9_]/g, '_') || fallback;

let wasmReady = false;

export async function ensureWasm(): Promise<void> {
  if (!wasmReady) {
    await init();
    wasmReady = true;
  }
}

export class RedStringEngine {
  private db: RelateDb | null = null;
  public lastRun: QueryRun | null = null;
  /** Money-flow relationship filter: `:SENT` for transaction data, any type for ICIJ ownership links. */
  private flow = ':SENT';

  async initFresh(): Promise<void> {
    await ensureWasm();
    if (this.db) {
      this.db.free();
    }
    this.db = new RelateDb();
    this.db.setStatementTimeout(4000);
    this.flow = ':SENT';
  }

  run(label: string, cypher: string, params?: Record<string, unknown>): QueryRun {
    if (!this.db) throw new Error('RelateDB not initialized');
    const t0 = performance.now();
    const raw = this.db.execute(cypher, params ? JSON.stringify(params) : null);
    const env: Envelope = JSON.parse(raw);
    const elapsedMs =
      env.error === null && typeof env.elapsed_ms === 'number'
        ? Number(env.elapsed_ms.toFixed(2))
        : Number((performance.now() - t0).toFixed(2));
    const result: QueryRun = {
      label,
      cypher: cypher.trim(),
      elapsedMs,
      rows: env.error === null ? (env.rows as Array<Record<string, unknown>>) : [],
      error: env.error,
    };
    this.lastRun = result;
    return result;
  }

  /** Bulk-load a transaction bundle. `devices`, `ips`, `infra_links` and `proactive_scan` are optional (blind / extracted cases omit them). */
  loadMuleBundle(bundle: any): { loadMs: number; nodes: number; edges: number } {
    if (!this.db) throw new Error('RelateDB not initialized');
    const t0 = performance.now();
    const accounts = (bundle.accounts ?? []) as any[];
    const devices = (bundle.devices ?? []) as any[];
    const ips = (bundle.ips ?? []) as any[];
    const txs = (bundle.transactions ?? []) as any[];
    const infra = (bundle.infra_links ?? []) as Array<[string, string, string]>;

    for (let i = 0; i < accounts.length; i += 500) {
      this.mustExecute(
        `UNWIND $rows AS r
         CREATE (:Account {
           id: r.id,
           bank_id: r.bank_id,
           holder_name: r.holder_name,
           account_age_days: r.account_age_days,
           is_laundering_gt: r.is_laundering_ground_truth,
           total_in: r.total_in,
           total_out: r.total_out
         })`,
        { rows: accounts.slice(i, i + 500) },
      );
    }
    if (devices.length > 0) {
      this.mustExecute(
        `UNWIND $rows AS r
         CREATE (:Device {id: r.id, os: r.os, model: r.model, synthetic: true})`,
        { rows: devices },
      );
    }
    if (ips.length > 0) {
      this.mustExecute(
        `UNWIND $rows AS r
         CREATE (:IPSubnet {id: r.cidr, cidr: r.cidr, country: r.country, vpn_proxy: r.vpn_proxy, synthetic: true})`,
        { rows: ips },
      );
    }

    for (let i = 0; i < txs.length; i += 300) {
      this.mustExecute(
        `UNWIND $rows AS r
         MATCH (a:Account {id: r.from_id}), (b:Account {id: r.to_id})
         CREATE (a)-[:SENT {
           tx_id: r.tx_id,
           amount: r.amount,
           currency: r.currency,
           payment_format: r.payment_format,
           ts: r.ts,
           ts_str: r.ts_str,
           is_laundering: r.is_laundering
         }]->(b)`,
        { rows: txs.slice(i, i + 300) },
      );
    }

    // Synthetic device & IP links
    for (const [accId, rel, targetId] of infra) {
      const label = rel === 'USED_DEVICE' ? 'Device' : 'IPSubnet';
      this.mustExecute(
        `MATCH (a:Account {id: $accId}), (x:${label} {id: $targetId})
         CREATE (a)-[:${ident(rel, 'LINKED_TO')} {synthetic: true}]->(x)`,
        { accId, targetId },
      );
    }

    // Stamp proactive daily watchdog (:Judgment) nodes
    const flagged = (bundle.proactive_scan?.flagged_accounts ?? []) as string[];
    if (flagged.length > 0) {
      this.mustExecute(
        `UNWIND $ids AS aid
         MATCH (a:Account {id: aid})
         CREATE (:Judgment {id: 'JDG-' + aid, actor: 'daily-mule-watchdog', status: 'FLAGGED_FOR_TRIAGE'})-[:DECIDED]->(a)`,
        { ids: flagged },
      );
    }

    return {
      loadMs: Number((performance.now() - t0).toFixed(1)),
      nodes: accounts.length + devices.length + ips.length,
      edges: txs.length + infra.length,
    };
  }

  loadIcijBundle(bundle: any): { loadMs: number; nodes: number; edges: number } {
    if (!this.db) throw new Error('RelateDB not initialized');
    const t0 = performance.now();
    this.flow = '';

    const byLabel: Record<string, any[]> = {};
    for (const n of bundle.nodes as any[]) {
      (byLabel[ident(n.label, 'Node')] ||= []).push(n);
    }
    for (const [label, rows] of Object.entries(byLabel)) {
      for (let i = 0; i < rows.length; i += 250) {
        this.mustExecute(
          `UNWIND $rows AS r
           CREATE (:${label} {
             id: r.id,
             name: r.name,
             jurisdiction: r.jurisdiction,
             countries: r.countries,
             source: r.source
           })`,
          { rows: rows.slice(i, i + 250) },
        );
      }
    }

    const byType: Record<string, any[]> = {};
    for (const r of bundle.relationships as any[]) {
      (byType[ident(r.type, 'CONNECTED_TO')] ||= []).push(r);
    }
    for (const [rtype, rows] of Object.entries(byType)) {
      for (let i = 0; i < rows.length; i += 250) {
        this.mustExecute(
          `UNWIND $rows AS r
           MATCH (a {id: r.from_id}), (b {id: r.to_id})
           CREATE (a)-[:${rtype}]->(b)`,
          { rows: rows.slice(i, i + 250) },
        );
      }
    }

    return {
      loadMs: Number((performance.now() - t0).toFixed(1)),
      nodes: bundle.nodes.length,
      edges: bundle.relationships.length,
    };
  }

  /** Bulk-load parsed CSV transactions as (:Account)-[:SENT]->(:Account). No rules run on load. */
  loadTransactionRows(rows: TxRow[]): { loadMs: number; nodes: number; edges: number } {
    if (!this.db) throw new Error('RelateDB not initialized');
    const t0 = performance.now();

    const accounts = new Map<string, { id: string; holder_name: string }>();
    for (const r of rows) {
      if (!accounts.has(r.from_id)) accounts.set(r.from_id, { id: r.from_id, holder_name: r.holder_from || r.from_id });
      if (!accounts.has(r.to_id)) accounts.set(r.to_id, { id: r.to_id, holder_name: r.holder_to || r.to_id });
    }
    this.mustExecute(
      `UNWIND $rows AS r
       CREATE (:Account {id: r.id, holder_name: r.holder_name, source: 'csv-upload'})`,
      { rows: Array.from(accounts.values()) },
    );
    const txs = rows.map((r, i) => ({
      tx_id: `CSV-${i + 1}`,
      from_id: r.from_id,
      to_id: r.to_id,
      amount: r.amount,
      ts: r.ts,
      currency: r.currency ?? 'USD',
      payment_format: r.payment_format ?? 'Unknown',
    }));
    for (let i = 0; i < txs.length; i += 300) {
      this.mustExecute(
        `UNWIND $rows AS r
         MATCH (a:Account {id: r.from_id}), (b:Account {id: r.to_id})
         CREATE (a)-[:SENT {tx_id: r.tx_id, amount: r.amount, ts: r.ts, currency: r.currency, payment_format: r.payment_format}]->(b)`,
        { rows: txs.slice(i, i + 300) },
      );
    }


    return {
      loadMs: Number((performance.now() - t0).toFixed(1)),
      nodes: accounts.size,
      edges: rows.length,
    };
  }

  private mustExecute(cypher: string, params: Record<string, unknown>): void {
    const r = this.run('Bulk Load', cypher, params);
    if (r.error) throw new Error(r.error);
  }

  private reach(aId: string, bId: string): { a: number; b: number } {
    const row = this.run('Bounded 3-Hop Reach', REACH_CYPHER, { aId, bId }).rows[0] ?? {};
    return { a: num(row.reach_a), b: num(row.reach_b) };
  }

  /** Write [:SAME_AS] + (:Judgment), measuring bounded reach before and after. */
  merge(c: DuplicateCandidate): { run: QueryRun; unlock: MergeUnlock } {
    const before = this.reach(c.aId, c.bId);
    const run = this.run(
      'Entity Resolution Merge (:SAME_AS)',
      `MATCH (a {id: $aId}), (b {id: $bId})
CREATE (a)-[:SAME_AS {reason: $reason}]->(b)
CREATE (:Judgment {id: 'MERGE-' + $aId + '-' + $bId, actor: 'analyst-entity-merger', status: 'RESOLVED_DUPLICATE'})-[:DECIDED]->(a)
RETURN a.id AS a_id, b.id AS b_id`,
      { aId: c.aId, bId: c.bId, reason: c.reason },
    );
    const after = this.reach(c.aId, c.bId);
    this.lastRun = run;
    return {
      run,
      unlock: { reachABefore: before.a, reachAAfter: after.a, reachBBefore: before.b, reachBAfter: after.b },
    };
  }

  unmerge(c: DuplicateCandidate): QueryRun {
    return this.run(
      'Undo Entity Merge',
      `MATCH (a {id: $aId})-[r:SAME_AS]-(b {id: $bId})
DELETE r
WITH count(r) AS removed
OPTIONAL MATCH (j:Judgment {id: 'MERGE-' + $aId + '-' + $bId})
DETACH DELETE j
RETURN removed`,
      { aId: c.aId, bId: c.bId },
    );
  }

  /** Re-run 2 flat rules + 4 graph detectors against the planted MULE-* ring. */
  evaluateEvasion(tightened: boolean): EvasionResult[] {
    return EVASION_CHECKS.map((c) => {
      const useTight = tightened && c.tightCypher !== undefined;
      const r = this.run(`A/B: ${c.title}`, useTight ? c.tightCypher! : c.cypher);
      const hits = num(r.rows[0]?.hits);
      const status: EvasionResult['status'] = hits > 0 ? 'caught' : c.expectSilent ? 'na' : 'missed';
      return {
        id: c.id,
        title: c.title,
        kind: c.kind,
        hits,
        status,
        tightened: useTight,
        note: r.error
          ? `Query error: ${r.error}`
          : status === 'na'
            ? c.silentNote ?? ''
            : useTight
              ? c.tightNote ?? ''
              : c.note,
      };
    });
  }

  /** Bounded 1..3 hop downstream reach + direct transfers through the target. */
  freezeBlast(tid: string): { run: QueryRun; blast: FreezeBlast } {
    const run = this.run(
      'Freeze Blast Radius (1..3 hops)',
      `MATCH (target {id: $tid})
OPTIONAL MATCH (target)-[${this.flow}]->{1,3}(downstream) WHERE NOT downstream:Judgment
WITH target, count(DISTINCT downstream) AS downstream_accounts
OPTIONAL MATCH (target)-[t${this.flow}]-(other) WHERE NOT other:Judgment
RETURN downstream_accounts, count(t) AS direct_transfers_cut,
       round(coalesce(sum(t.amount), 0), 2) AS volume_halted`,
      { tid },
    );
    const row = run.rows[0] ?? {};
    return {
      run,
      blast: {
        downstreamAccounts: num(row.downstream_accounts),
        directTransfersCut: num(row.direct_transfers_cut),
        volumeHalted: num(row.volume_halted),
      },
    };
  }

  /**
   * Label-free 0-100 mule risk: structural Cypher signals, analyst (:Judgment) overrides,
   * then one round of neighbor propagation. Writes a.risk_score / a.risk_tier back to RelateDB.
   */
  computeAutoRiskScores(): { rows: AccountRiskRow[]; run: QueryRun; elapsedMs: number } {
    const t0 = performance.now();
    const run = this.run('Auto Risk Scorer (0-100, Unlabeled)', RISK_SIGNALS_CYPHER);
    if (run.error) throw new Error(run.error);

    const neighbors = new Map<string, string[]>();
    const rows: AccountRiskRow[] = run.rows.map((r) => {
      const id = String(r.id);
      neighbors.set(id, ((r.neighbors as unknown[] | null) ?? []).map(String));
      const feedback =
        r.feedback === 'CONFIRMED_MULE' || r.feedback === 'WHITELISTED_BENIGN' ? r.feedback : null;
      const reasons = RISK_WEIGHTS.filter(([sig]) => r[sig] === true).map(([, , why]) => why);
      const raw = RISK_WEIGHTS.reduce((s, [sig, pts]) => s + (r[sig] === true ? pts : 0), 0);
      const score = feedback === 'CONFIRMED_MULE' ? 100 : feedback === 'WHITELISTED_BENIGN' ? 0 : Math.min(100, raw);
      if (feedback === 'CONFIRMED_MULE') reasons.unshift('Analyst confirmed mule');
      if (feedback === 'WHITELISTED_BENIGN') reasons.splice(0, reasons.length, 'Analyst whitelisted');
      return { id, holder: String(r.holder ?? id), score, tier: tierFor(score), reasons, feedback, groundTruth: r.gt === true };
    });

    // Hot set is frozen before propagation so the boost spreads exactly one hop.
    const hot = new Set(rows.filter((r) => r.feedback === 'CONFIRMED_MULE' || r.score >= 60).map((r) => r.id));
    for (const r of rows) {
      if (r.feedback !== null) continue;
      if (!(neighbors.get(r.id) ?? []).some((n) => hot.has(n))) continue;
      r.score = Math.min(100, r.score + 15);
      r.tier = tierFor(r.score);
      r.reasons.push(PROPAGATION_REASON);
    }

    for (let i = 0; i < rows.length; i += 500) {
      this.mustExecute(
        `UNWIND $rows AS r
         MATCH (a:Account {id: r.id})
         SET a.risk_score = r.score, a.risk_tier = r.tier`,
        { rows: rows.slice(i, i + 500).map(({ id, score, tier }) => ({ id, score, tier })) },
      );
    }

    rows.sort((x, y) => y.score - x.score || x.id.localeCompare(y.id));
    this.lastRun = run;
    return { rows, run, elapsedMs: Number((performance.now() - t0).toFixed(1)) };
  }

  /** Replace the analyst-feedback (:Judgment) on an account; `null` clears it. */
  setAccountFeedback(accountId: string, status: FeedbackStatus | null): QueryRun {
    const run = this.run(
      status ? `Analyst Feedback: ${status}` : 'Analyst Feedback: Clear',
      `MATCH (a {id: $aid}) WHERE NOT a:Judgment
OPTIONAL MATCH (old:Judgment {actor: 'analyst-feedback'})-[:DECIDED]->(a)
DETACH DELETE old
WITH DISTINCT a
UNWIND CASE WHEN $status IS NULL THEN [] ELSE [$status] END AS s
CREATE (:Judgment {id: 'FB-' + a.id, actor: 'analyst-feedback', status: s})-[:DECIDED]->(a)
RETURN a.id AS account_id, s AS status`,
      { aid: accountId, status },
    );
    if (run.error) throw new Error(run.error);
    return run;
  }
  /** Case-insensitive id / name match over every non-audit node, top 8. */
  searchNodes(query: string): NodeHit[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const run = this.run(
      'Search Nodes',
      `MATCH (n) WHERE NOT n:Judgment
  AND (toLower(n.id) CONTAINS $q OR toLower(coalesce(n.holder_name, n.name, '')) CONTAINS $q)
RETURN n.id AS id, labels(n)[0] AS type, coalesce(n.holder_name, n.name, n.id) AS label,
       coalesce(n.is_laundering_gt, false) AS gt
ORDER BY CASE WHEN toLower(n.id) = $q THEN 0 ELSE 1 END, n.id LIMIT 8`,
      { q },
    );
    return run.rows.map((r) => ({ id: String(r.id), label: String(r.label), type: String(r.type), groundTruth: r.gt === true }));
  }

  /** Every 1-hop neighbor id of a node, any relationship type, audit nodes excluded. */
  neighborIds(id: string): string[] {
    const run = this.run(
      'Expand +1 Hop',
      `MATCH (a {id: $id})--(b) WHERE NOT b:Judgment RETURN DISTINCT b.id AS id LIMIT 60`,
      { id },
    );
    return run.rows.map((r) => String(r.id));
  }

  /** Undirected bounded shortest path, ignoring (:Judgment) audit nodes. */
  shortestPath(from: string, to: string): { run: QueryRun; ids: string[] } {
    const run = this.run(
      'Find Connection (Shortest Path)',
      `MATCH p = SHORTEST 1 (a {id: $from})-[*1..6]-(b {id: $to})
WHERE NONE(n IN nodes(p) WHERE n:Judgment)
RETURN [n IN nodes(p) | n.id] AS ids, length(p) AS hops`,
      { from, to },
    );
    return { run, ids: ((run.rows[0]?.ids as unknown[] | undefined) ?? []).map(String) };
  }

  /** Threshold-driven structural search. Every threshold is a query parameter, none is hard-coded. */
  findPattern(mode: PatternMode, p: PatternParams): { run: QueryRun; rows: PatternRow[] } {
    const F = this.flow;
    const head = `RETURN a.id AS id, labels(a)[0] AS type, coalesce(a.holder_name, a.name, a.id) AS label,
       coalesce(a.is_laundering_gt, false) AS gt`;
    let title: string;
    let cypher: string;
    let params: Record<string, unknown>;
    let fmt: (r: Record<string, unknown>) => [metric: string, detail: string];
    if (mode === 'passthrough') {
      title = `Pass-Through ≥ ${p.minPassPct}%, ≤ ${p.maxDelayMin} min`;
      params = { minRatio: p.minPassPct / 100, maxDelay: p.maxDelayMin * 60 };
      cypher = `MATCH (s)-[i${F}]->(a)-[o${F}]->(d)
WHERE NOT s:Judgment AND NOT a:Judgment AND s.id <> d.id
  AND coalesce(o.ts, 0) >= coalesce(i.ts, 0) AND coalesce(o.ts, 0) - coalesce(i.ts, 0) <= $maxDelay
WITH a, count(*) AS relays, min(coalesce(o.ts, 0) - coalesce(i.ts, 0)) AS fastest
MATCH (a)<-[i2${F}]-(x) WHERE NOT x:Judgment
WITH a, relays, fastest, sum(coalesce(i2.amount, 1)) AS total_in
MATCH (a)-[o2${F}]->(y) WHERE NOT y:Judgment
WITH a, relays, fastest, total_in, sum(coalesce(o2.amount, 1)) AS total_out
WITH a, relays, fastest, total_in, total_out, toFloat(total_out) / total_in AS ratio
WHERE ratio >= $minRatio AND ratio <= 1.1
${head}, relays, fastest, round(ratio * 100) AS pct
ORDER BY relays DESC, ratio DESC LIMIT 25`;
      fmt = (r) => [`${num(r.pct)}%`, `${num(r.relays)} relay${num(r.relays) === 1 ? '' : 's'} · fastest ${Math.round(num(r.fastest) / 60)} min`];
    } else if (mode === 'hubs') {
      title = `Hubs ≥ ${p.minConnections} Connections`;
      params = { minConn: p.minConnections };
      cypher = `MATCH (a)-[r${F}]-(b)
WHERE NOT a:Judgment AND NOT b:Judgment AND a.id <> b.id
WITH a, count(DISTINCT b) AS degree, count(r) AS links,
     sum(CASE WHEN startNode(r) = a THEN 1 ELSE 0 END) AS out_links
WHERE degree >= $minConn
${head}, degree, links - out_links AS in_links, out_links
ORDER BY degree DESC, a.id LIMIT 25`;
      fmt = (r) => [String(num(r.degree)), `${num(r.in_links)} in · ${num(r.out_links)} out`];
    } else {
      // Quantifier bounds cannot be parameters, so the slider value is clamped to an int literal.
      const hops = Math.min(5, Math.max(2, Math.round(p.maxLoopHops)));
      title = `Cycles ≤ ${hops} Hops, ≤ ${p.loopWindowMin} min`;
      params = { window: p.loopWindowMin * 60 };
      cypher = `MATCH p = (a)-[${F}]->{2,${hops}}(a)
WHERE NOT a:Judgment
WITH a, length(p) AS hops, [r IN relationships(p) | coalesce(r.ts, 0)] AS tss
WITH a, hops, reduce(hi = tss[0], t IN tss | CASE WHEN t > hi THEN t ELSE hi END)
            - reduce(lo = tss[0], t IN tss | CASE WHEN t < lo THEN t ELSE lo END) AS span
WHERE span <= $window
WITH a, count(*) AS loops, min(hops) AS shortest, min(span) AS tightest
${head}, loops, shortest, tightest
ORDER BY loops DESC, a.id LIMIT 25`;
      fmt = (r) => [String(num(r.loops)), `shortest ${num(r.shortest)} hops · within ${Math.round(num(r.tightest) / 60)} min`];
    }
    const run = this.run(title, cypher, params);
    return {
      run,
      rows: run.rows.map((r) => {
        const [metric, detail] = fmt(r);
        return { id: String(r.id), label: String(r.label), type: String(r.type), metric, detail, groundTruth: r.gt === true };
      }),
    };
  }
}

const PASSTHROUGH_MATCH = `MATCH (v:Account)-[t1:SENT]->(m1:Account)-[t2:SENT]->(m2:Account)-[t3:SENT]->(c:Account)
WHERE v.id <> m1.id AND m1.id <> m2.id AND m2.id <> c.id AND v.id <> c.id
  AND t2.ts >= t1.ts AND (t2.ts - t1.ts) <= 3600
  AND t3.ts >= t2.ts AND (t3.ts - t2.ts) <= 3600
  AND t2.amount >= t1.amount * 0.70 AND t2.amount <= t1.amount * 1.05
  AND t3.amount >= t2.amount * 0.70 AND t3.amount <= t2.amount * 1.05`;

const SMURF_MATCH = `MATCH (src:Account)-[inTx:SENT]->(hub:Account)-[outTx:SENT]->(dst:Account)
WHERE src.id <> dst.id AND outTx.ts >= inTx.ts AND (outTx.ts - inTx.ts) <= 7200
WITH hub, count(DISTINCT src) AS senders, count(DISTINCT dst) AS receivers,
     sum(inTx.amount) AS total_in, sum(outTx.amount) AS total_out
WHERE senders >= 3 AND total_out >= total_in * 0.75`;

const CYCLE_MATCH = `MATCH (a:Account)-[t1:SENT]->(b:Account)-[t2:SENT]->(c:Account)-[t3:SENT]->(d:Account)-[t4:SENT]->(a)
WHERE a.id < b.id AND a.id < c.id AND a.id < d.id
  AND b.id <> c.id AND c.id <> d.id AND b.id <> d.id
  AND t2.ts >= t1.ts AND t3.ts >= t2.ts AND t4.ts >= t3.ts
  AND (t4.ts - t1.ts) <= 14400`;

const RING = `STARTS WITH 'MULE-'`;

/** Ring-scoped A/B checks. `tightCypher` is the patched rule applied by "Tighten Cypher Rule". */
const EVASION_CHECKS: Array<{
  id: string;
  title: string;
  kind: 'flat' | 'graph';
  cypher: string;
  note: string;
  tightCypher?: string;
  tightNote?: string;
  expectSilent?: boolean;
  silentNote?: string;
}> = [
  {
    id: 'flat_amount',
    title: 'Single-Tx ≥ $9,200',
    kind: 'flat',
    note: 'Per-transaction threshold on hub outflows.',
    cypher: `MATCH (:Account {id: 'MULE-HUB1'})-[t:SENT]->(:Account)
WHERE t.amount >= 9200
RETURN count(t) AS hits`,
    tightNote: 'Patched: 24h sum per counterparty ≥ $9,200 (anti-structuring).',
    tightCypher: `MATCH (:Account {id: 'MULE-HUB1'})-[t:SENT]->(m:Account)
WITH m, sum(t.amount) AS total, max(t.ts) - min(t.ts) AS span
WHERE total >= 9200 AND span <= 86400
RETURN count(m) AS hits`,
  },
  {
    id: 'flat_velocity',
    title: '1-Hop < 15m Velocity',
    kind: 'flat',
    note: 'Mule forwards a hub deposit within 15 minutes.',
    cypher: `MATCH (:Account {id: 'MULE-HUB1'})-[i:SENT]->(m:Account)-[o:SENT]->(:Account)
WHERE o.ts >= i.ts AND o.ts - i.ts <= 900
RETURN count(DISTINCT m) AS hits`,
    tightNote: 'Patched: velocity window widened to 2 hours.',
    tightCypher: `MATCH (:Account {id: 'MULE-HUB1'})-[i:SENT]->(m:Account)-[o:SENT]->(:Account)
WHERE o.ts >= i.ts AND o.ts - i.ts <= 7200
RETURN count(DISTINCT m) AS hits`,
  },
  {
    id: 'passthrough',
    title: 'Pass-Through Chain',
    kind: 'graph',
    note: 'Strict 3-hop, 60-min, 70–105% value band through a ring mule.',
    cypher: `${PASSTHROUGH_MATCH}
  AND m1.id ${RING}
RETURN count(*) AS hits`,
    tightNote: 'Patched: QPP -[:SENT]->{2,5} hub → off-ramp, any hop count.',
    tightCypher: `MATCH (:Account {id: 'MULE-HUB1'})-[:SENT]->{2,5}(:Account {id: 'MULE-CASH'})
RETURN count(*) AS hits`,
  },
  {
    id: 'smurf_hub',
    title: 'Smurfing Hub',
    kind: 'graph',
    note: '≥3 senders fan in, ≥75% forwarded within 2h.',
    cypher: SMURF_MATCH.replace('WHERE src.id', `WHERE hub.id ${RING} AND src.id`) + '\nRETURN count(hub) AS hits',
  },
  {
    id: 'cycle',
    title: 'Circular Cycle',
    kind: 'graph',
    note: 'Time-ordered 4-account loop through a ring account.',
    cypher: `${CYCLE_MATCH}
  AND (a.id ${RING} OR b.id ${RING} OR c.id ${RING} OR d.id ${RING})
RETURN count(*) AS hits`,
    expectSilent: true,
    silentNote: 'Ring has no round-trip loop, so silence is correct.',
  },
  {
    id: 'qpp_infra',
    title: 'QPP {2,5} + Shared Infra',
    kind: 'graph',
    note: 'Victim → off-ramp path of 2–5 hops, or ring mules sharing a device/IP.',
    cypher: `MATCH (v:Account {id: 'MULE-V01'})
OPTIONAL MATCH (v)-[:SENT]->{2,5}(cash:Account {id: 'MULE-CASH'})
WITH count(cash) AS paths
OPTIONAL MATCH (a:Account)-[:USED_DEVICE|LOGGED_IN_FROM]->(x)<-[:USED_DEVICE|LOGGED_IN_FROM]-(b:Account)
WHERE a.id ${RING} AND b.id ${RING} AND a.id < b.id
WITH paths, count(x) AS shared_infra
RETURN paths + shared_infra AS hits`,
  },
];

// Legal-form and honorific tokens that never distinguish two identities.
const NAME_STOPWORDS = new Set([
  'the', 'ltd', 'limited', 'inc', 'incorporated', 'corp', 'corporation', 'co', 'company', 'llc',
  'sa', 'ag', 'bv', 'nv', 'gmbh', 'plc', 'lda', 'mr', 'mrs', 'ms', 'dr',
]);

function nameTokens(name: string): string[] {
  return name
    .toLowerCase()
    .replace(/\b([a-z])\.(?=[a-z]\.)/g, '$1') // "s.a." -> "sa", "b.v." -> "bv"
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && !NAME_STOPWORDS.has(w));
}

function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/** Same token count, every token equal or a 1–2 letter typo, at least one exact anchor token. */
function closeSpelling(ta: string[], tb: string[]): boolean {
  if (ta.length !== tb.length) return false;
  let exact = 0;
  for (let i = 0; i < ta.length; i++) {
    if (ta[i] === tb[i]) {
      exact++;
      continue;
    }
    const len = Math.min(ta[i].length, tb[i].length);
    if (len < 5 || editDistance(ta[i], tb[i]) > (len >= 8 ? 2 : 1)) return false;
  }
  return exact > 0 && exact < ta.length;
}

/** "R. Sharma" / "R. K. Sharma" vs "Rahul Sharma": shared full tokens + an initial standing for the missing one. */
function initialVariant(ta: string[], tb: string[]): boolean {
  const full = (t: string[]) => t.filter((w) => w.length > 1);
  const inits = (t: string[]) => t.filter((w) => w.length === 1);
  const [fa, fb] = [full(ta), full(tb)];
  if (fa.length === 0 || fb.length === 0) return false;
  const [short, long, shortInits] = fa.length <= fb.length ? [fa, fb, inits(ta)] : [fb, fa, inits(tb)];
  if (!short.every((w) => long.includes(w)) || !short.some((w) => w.length >= 4)) return false;
  const missing = long.filter((w) => !short.includes(w));
  return missing.length > 0 && missing.every((w) => shortInits.includes(w[0]));
}

/**
 * Fuzzy duplicate-identity candidates, strongest variants first (max 12).
 * `includeIdenticalTwins=false` skips byte-identical names, which collide by chance in synthetic KYC data.
 */
export function computeNameCandidates(
  items: Array<{ id: string; name: string }>,
  includeIdenticalTwins = true,
): DuplicateCandidate[] {
  const rows = items
    .filter((it) => it.name)
    .map((it) => {
      const tokens = nameTokens(it.name);
      return { ...it, tokens, core: [...tokens].sort().join(' ') };
    })
    .filter((r) => r.tokens.length > 0);

  // Names repeated >3 times are placeholders (e.g. ICIJ "THE BEARER"), not identities.
  const coreCount = new Map<string, number>();
  for (const r of rows) coreCount.set(r.core, (coreCount.get(r.core) ?? 0) + 1);
  const usable = rows.filter((r) => (coreCount.get(r.core) ?? 0) <= 3);

  type Row = (typeof usable)[number];
  const found: Array<DuplicateCandidate & { rank: number }> = [];
  const add = (a: Row, b: Row, reason: string, rank: number) =>
    found.push({ id: `${a.id}|${b.id}`, aId: a.id, aName: a.name, bId: b.id, bName: b.name, reason, merged: false, rank });

  const firstByCore = new Map<string, Row>();
  for (const b of usable) {
    const twin = firstByCore.get(b.core);
    if (twin) {
      if (twin.id === b.id) continue;
      if (twin.tokens.join(' ') !== b.tokens.join(' ')) add(twin, b, 'Token-order variant (e.g. "SHARMA, Rahul")', 0);
      else if (twin.name !== b.name) add(twin, b, 'Same name, legal-suffix / casing variant', 1);
      else if (includeIdenticalTwins) add(twin, b, 'Identical name on separate records', 2);
      continue;
    }
    for (const a of firstByCore.values()) {
      if (closeSpelling(a.tokens, b.tokens)) add(a, b, 'Close spelling (1–2 letter typo)', 0);
      else if (initialVariant(a.tokens, b.tokens)) add(a, b, 'Initial / abbreviated given name', 0);
    }
    firstByCore.set(b.core, b);
  }
  // ponytail: O(n x distinct names) scan, fine for <5k names; add token-bucket blocking beyond that.
  return found
    .sort((x, y) => x.rank - y.rank)
    .slice(0, 12)
    .map(({ rank: _rank, ...c }) => c);
}
