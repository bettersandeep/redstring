import init, { RelateDb } from '@relate/relate-wasm';
import { type ColumnMapping } from './csvImport';
import { streamTransactionFile } from './parquetImport';

interface Envelope {
  columns: string[];
  rows: Array<Record<string, unknown>>;
  stats: Record<string, unknown>;
  error: string | null;
  elapsed_ms?: number;
}

export type DatasetKey = 'ibm' | 'paysim' | 'icij' | 'atlas' | 'custom' | 'case';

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
  /** Cut off 1-3 hops downstream of the frozen node. */
  cutOff?: boolean;
  /** A (:Judgment) written by an AI agent (`actor` starts with 'agent:'). */
  agent?: boolean;
  groundTruth?: boolean;
  /** A (:Judgment {status: 'SUSPECTED'}) is on this node, from a rule such as Convicted Exposure. */
  suspected?: boolean;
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
  cutOff?: boolean;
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
  /** Ids cut off 1-3 hops downstream of the frozen node, tinted on the board. */
  cutOffIds: string[];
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
  /** Full-text relevance; absent on the CONTAINS fallback. */
  score?: number;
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
  /** 'true' / '1' / 'yes' marks the account as labelled illicit (is_laundering_gt). */
  illicit_from?: string;
  illicit_to?: string;
  /** Transfer status, e.g. Success / Failed. Convicted Exposure skips non-success transfers unless told not to. */
  status?: string;
  /** Account kind, e.g. member / outside_vpa / merchant. Convicted Exposure can filter on it. */
  kind_from?: string;
  kind_to?: string;
  /** Optional device and location columns for multi-hop fraud ring discovery. */
  device_from?: string;
  device_to?: string;
  location_from?: string;
  location_to?: string;
  ip_prefix?: string;
}

export interface HopExploreOptions {
  hops: 1 | 2 | 3;
  direction: 'out' | 'in' | 'both';
  minAmount?: number;
  maxAmount?: number;
  onlyCompleted?: boolean;
  hideGateways?: boolean;
  maxNodesPerHop?: number;
  currency?: string;
}

export interface HopLayerSummary {
  hop: number;
  accounts: number;
  transfers: number;
  totalAmount: number;
  flaggedAccounts: number;
  summary: string;
}

export interface HopExploreResult {
  seedId: string;
  hops: 1 | 2 | 3;
  direction: 'out' | 'in' | 'both';
  nodeIds: string[];
  hopByNodeId: Record<string, number>;
  deviceIds: string[];
  locationIds: string[];
  layers: HopLayerSummary[];
  summary: string[];
  elapsedMs: number;
  run: QueryRun;
}

/** Convicted Exposure thresholds: every one is a query parameter. */
export interface ExposureParams {
  /** Distinct convicted accounts the candidate dealt with. */
  minConvicted: number;
  /** Transfers between the candidate and convicted accounts. */
  minTransfers: number;
  direction: 'both' | 'in' | 'out';
  /** Account kind to keep; '' keeps every kind. */
  kind: string;
  /** Leave out accounts with more distinct counterparties than this: gateways and exchanges. */
  maxCounterparties: number;
  includeFailed: boolean;
}

export interface ExposureRow {
  id: string;
  label: string;
  type: string;
  convicted: number;
  transfers: number;
  amount: number;
  counterparties: number;
  convictedIds: string[];
}

/**
 * Convicted Exposure, the part shared by the finder and the stamp. A convicted account has a ground-truth label
 * (for example from fraud reports) or a CONFIRMED_MULE judgment. It starts from each candidate, so every aggregate is per account:
 * one aggregate over all candidates of a 2M-transfer graph passes Relate's 256 MB value limit. `id(u) % $buckets`
 * splits the candidates over several statements when one statement passes Relate's limits (runBucketed).
 * Keep this text in step with the redstring-investigator skill and the Relate extension: exposure.check.ts fails if
 * they drift.
 */
export const EXPOSURE_MATCH = `MATCH (u:Account)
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
WHERE counterparties <= $maxCounterparties`;

export const EXPOSURE_FIND = `${EXPOSURE_MATCH}
RETURN u.id AS id, labels(u)[0] AS type, coalesce(u.holder_name, u.id) AS label,
       convicted, transfers, amount, counterparties, convicted_ids[0..50] AS convicted_ids
ORDER BY convicted DESC, transfers DESC, id
LIMIT $limit`;

/** Clears the rule's earlier stamps, so a stamp at new thresholds never leaves stale suspects behind. */
export const EXPOSURE_CLEAR = `MATCH (j:Judgment {actor: 'rule:convicted-exposure'})
DETACH DELETE j
RETURN count(*) AS cleared`;

export const EXPOSURE_STAMP = `${EXPOSURE_MATCH}
CREATE (j:Judgment {id: 'EXPOSURE-' + u.id, actor: 'rule:convicted-exposure', status: 'SUSPECTED',
  note: 'Dealt with ' + toString(convicted) + ' convicted accounts in ' + toString(transfers) + ' transfers. Rule: ' + $rule,
  cites: [u.id] + convicted_ids, convicted: convicted, transfers: transfers, created_at: $now})-[:DECIDED]->(u)
RETURN count(j) AS stamped`;

/** An account with more links than this is a supernode (a gateway, a big merchant): Cycles never passes one. */
const SUPERNODE_LINKS = 200;

/** 4^4 = 256 statements: past that, a refusal is reported instead of split further. */
const MAX_BUCKETS = 256;

/** Relate refused a statement for size, not for a mistake in it: the same work in more, smaller statements can pass. */
const isRelateLimit = (err: string): boolean => /NestedEvaluationBudgetExceeded|safety limit/i.test(err);

/** The thresholds in words, for the stamp's note. */
export function exposureRule(p: ExposureParams): string {
  return `>= ${p.minConvicted} convicted, >= ${p.minTransfers} transfers, direction ${p.direction}, kind ${p.kind || 'any'}, ` +
    `<= ${p.maxCounterparties} counterparties, ${p.includeFailed ? 'all statuses' : 'success only'}`;
}

export interface WalkCandidate {
  toId: string;
  toLabel: string;
  edgeType: string;
  score: number;
  reasons: string[];
  amount?: number;
  ts?: number;
  tsStr?: string;
  dwellSec?: number;
  retentionPct?: number;
  skippedReason?: string;
  /** Shared :Device / :IPSubnet the cursor walked through on a red-string bridge hop. */
  via?: string;
}

export interface WalkStep {
  hop: number;
  fromId: string;
  fromLabel: string;
  chosen: WalkCandidate | null;
  alternatives: WalkCandidate[];
  stopReason: string | null;
  cypher: string;
  elapsedMs: number;
}

export interface WalkResult {
  seedId: string;
  seedLabel: string;
  mode: 'transaction' | 'ownership';
  steps: WalkStep[];
  visitedIds: string[];
  summary: string;
  totalElapsedMs: number;
}

/** Outgoing money from the cursor. */
const walkSentCypher = (L: string) => `MATCH (a${L} {id: $cur})-[t:SENT]->(b)
RETURN b.id AS id, t.amount AS amount, t.ts AS ts, t.ts_str AS ts_str, t.payment_format AS fmt, t.status AS status
ORDER BY ts LIMIT 300`;

/** A transfer moved money unless its status says otherwise; data without a status column counts as moved. */
const MOVED_STATUSES = ['success', 'succeeded', 'completed'];
const movedMoney = (status: unknown): boolean => status == null || MOVED_STATUSES.includes(String(status).toLowerCase());
/** How long after a transfer the receiver must send money on for "money moves on". */
const ONWARD_WINDOW_SEC = 86400;

/** For each (target, arrival time): does the target send money on within the window? */
const walkOnwardCypher = (L: string) => `UNWIND $pairs AS p
MATCH (b${L} {id: p.id})
RETURN p.id AS id, p.ts AS ts, COUNT {
  MATCH (b)-[o:SENT]->(x) WHERE x <> b
    AND (o.status IS NULL OR toLower(o.status) IN $moved)
    AND (p.ts IS NULL OR (o.ts >= p.ts AND o.ts - p.ts <= $window))
} > 0 AS onward`;

/** Red-string bridges: a shared device / IP subnet, or an analyst [:SAME_AS] merge. */
const walkBridgeCypher = (L: string) => `MATCH (a${L} {id: $cur})-[:USED_DEVICE|LOGGED_IN_FROM]->(x)<-[:USED_DEVICE|LOGGED_IN_FROM]-(b)
WHERE b.id <> a.id
RETURN b.id AS id, labels(x)[0] AS kind, x.id AS via
UNION
MATCH (a${L} {id: $cur})-[:SAME_AS]-(b)
RETURN b.id AS id, 'SAME_AS' AS kind, null AS via`;

/** Degree + analyst whitelist for every candidate target. */
const walkStatsCypher = (L: string) => `UNWIND $ids AS bid
MATCH (b${L} {id: bid})
OPTIONAL MATCH (b)-[o:SENT]->()
WITH b, count(o) AS out_deg
OPTIONAL MATCH (b)<-[i:SENT]-()
WITH b, out_deg, count(i) AS in_deg
OPTIONAL MATCH (j:Judgment {status: 'WHITELISTED_BENIGN'})-[:DECIDED]->(b)
RETURN b.id AS id, coalesce(b.holder_name, b.name, b.id) AS label, out_deg, in_deg, count(j) > 0 AS benign`;

/** Every ownership / officer / intermediary link from the cursor, with degree and jurisdictions. */
const walkOwnershipCypher = (L: string) => `MATCH (a${L} {id: $cur})-[r]-(b) WHERE NOT b:Judgment
OPTIONAL MATCH (b)--(n) WHERE NOT n:Judgment
WITH a, r, b, count(DISTINCT n) AS deg
OPTIONAL MATCH (j:Judgment {status: 'WHITELISTED_BENIGN'})-[:DECIDED]->(b)
RETURN b.id AS id, coalesce(b.name, b.holder_name, b.id) AS label, type(r) AS rel,
       coalesce(a.jurisdiction, '') AS ja, coalesce(b.jurisdiction, '') AS jb, deg, count(j) > 0 AS benign
LIMIT 300`;

const CASHOUT_FORMATS = new Set(['CASH_OUT', 'Crypto-Ramp']);
/** Marker for a target that only looks like a sink because the slice ends there. */
const NO_OUTFLOW = 'has 0 outgoing :SENT edges in this slice';

const STOP_TEXT: Record<string, string> = {
  CYCLE_CLOSED: 'the money returned to an account already on the walk',
  REACHED_CASHOUT_SINK: 'the money reached a cash-out sink',
  END_OF_DATA: 'the account has no outgoing payments in this data slice (not proof of a cash-out)',
  STOPPED_AT_SUPERNODE_OR_BENIGN: 'every onward branch is a supernode, whitelisted benign, or already walked',
  NO_FORWARD_EDGES: 'no scoring onward link exists',
  MAX_HOPS_REACHED: 'the hop budget is used up',
};

const CURRENCY_SYMBOLS: Record<string, string> = {
  INR: '₹',
  USD: '$',
  EUR: '€',
  GBP: '£',
  JPY: '¥',
  AED: 'AED ',
  SGD: 'S$',
};

/** Format a transfer amount with the dataset's or user's chosen currency (or plain number when blank). */
export function formatAmount(value: number, currency?: string | null): string {
  const rounded = Math.round(value);
  const code = (currency ?? '').trim().toUpperCase();
  if (!code || code === 'NONE') {
    return rounded.toLocaleString('en-US');
  }
  const locale = code === 'INR' ? 'en-IN' : 'en-US';
  const sym = CURRENCY_SYMBOLS[code];
  return sym ? `${sym}${rounded.toLocaleString(locale)}` : `${rounded.toLocaleString(locale)} ${code}`;
}

const fmtAmt = (v: number, currency?: string | null): string => formatAmount(v, currency);
const fmtDwell = (sec: number): string => (sec < 3600 ? `${Math.round(sec / 60)}m` : `${(sec / 3600).toFixed(1)}h`);

/** Highest score first; ties go to the earliest transfer, then the id. */
const byScore = (x: WalkCandidate, y: WalkCandidate): number =>
  y.score - x.score || (x.ts ?? Infinity) - (y.ts ?? Infinity) || x.toId.localeCompare(y.toId);

const reachCypher = (L: string) => `MATCH (a${L} {id: $aId})
OPTIONAL MATCH (a)-[*1..3]-(n) WHERE NOT n:Judgment
WITH count(DISTINCT n) AS reach_a
MATCH (b${L} {id: $bId})
OPTIONAL MATCH (b)-[*1..3]-(m) WHERE NOT m:Judgment
RETURN reach_a, count(DISTINCT m) AS reach_b`;

const num = (v: unknown): number => Number(v ?? 0) || 0;

/** Label / relationship type from bundle data, made safe to splice into Cypher. */
const ident = (v: unknown, fallback: string): string => String(v ?? '').replace(/[^A-Za-z0-9_]/g, '_') || fallback;

const SEARCH_INDEX = 'rs_search';

/**
 * Plain words become a ranked full-text query: each word as a prefix and, from 4 letters, within 1-2 edits.
 * Relate's parser has no grouping or `+`, so words are OR-ed and nodes matching more of them rank higher.
 * Text that already uses query syntax (~ * ? " AND OR) is passed through as typed.
 */
export function fulltextQuery(input: string): string {
  const raw = input.trim();
  if (/[~*?"]|\b(AND|OR|NOT)\b/.test(raw)) return raw;
  return raw
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .flatMap((t) => (t.length >= 4 ? [`${t}*`, `${t}~`] : [`${t}*`]))
    .join(' ');
}

/** Where the store lives: an OPFS store that survives a reload, or memory only. */
export interface Workspace {
  mode: 'opfs' | 'memory';
  store: string | null;
  restored: boolean;
  note: string | null;
}

export interface WorkspaceState {
  /** Every [:SAME_AS]; `unlock` is the reach the Merger measured when it wrote the edge. */
  merges: Array<{ aId: string; bId: string; unlock?: MergeUnlock }>;
  feedback: Array<[string, FeedbackStatus]>;
  frozen: string | null;
  evasion: Record<EvasionMutation, boolean>;
}

/** A (:Judgment)-[:DECIDED]->(target), in the shared case-file shape. Agents write `actor: 'agent:<name>'`. */
export interface CaseJudgment {
  id: string;
  actor: string;
  status: string;
  note?: string | null;
  cites?: string[];
  target_id: string;
  created_at?: string | null;
  /** Extra keys from pipeline stores (e.g. detectors, run_at) are kept as properties. */
  [extra: string]: unknown;
}

const JUDGMENT_KEYS = new Set(['id', 'actor', 'status', 'note', 'cites', 'target_id', 'created_at']);

/** A judgment's extra keys as storable properties: scalars and scalar lists as-is, anything else as JSON text. */
function extraProps(j: Record<string, unknown>): Record<string, unknown> {
  const scalar = (v: unknown) => v === null || ['string', 'number', 'boolean'].includes(typeof v);
  return Object.fromEntries(
    Object.entries(j)
      .filter(([k, v]) => !JUDGMENT_KEYS.has(k) && v !== undefined && v !== null)
      .map(([k, v]) => [k.replace(/[^A-Za-z0-9_]/g, '_'), scalar(v) || (Array.isArray(v) && v.every(scalar)) ? v : JSON.stringify(v)]),
  );
}

export const isAgentActor = (actor: string | null | undefined): boolean => String(actor ?? '').startsWith('agent:');

const rowToJudgment = (r: Record<string, unknown>): CaseJudgment => ({
  ...Object.fromEntries(Object.entries((r.props as Record<string, unknown> | null) ?? {}).filter(([k]) => !JUDGMENT_KEYS.has(k))),
  id: String(r.id),
  actor: String(r.actor ?? ''),
  status: String(r.status ?? ''),
  note: r.note == null ? null : String(r.note),
  cites: ((r.cites as unknown[] | null) ?? []).map(String),
  target_id: String(r.target_id ?? ''),
  created_at: r.created_at == null ? null : String(r.created_at),
});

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
  /**
   * Every label of the store, as `:A|B|...`, for lookups by id: `(a${this.L} {id: $id})` uses the id indexes
   * ensureIndexes creates, where `(a {id: $id})` scans every node. Empty until ensureIndexes runs.
   */
  private L = '';
  /** Statements per run that last passed Relate's limits on this store, per bucketed query; see runBucketed. */
  private buckets = new Map<string, number>();

  async initFresh(): Promise<void> {
    await this.open(null);
  }

  /**
   * Open the store for one dataset. `store` names an OPFS store (`opfs://<store>`, dedicated worker only);
   * null, or an OPFS failure, falls back to an in-memory store. `clear` empties a persistent store first.
   */
  async open(store: string | null, clear = false): Promise<Workspace> {
    await ensureWasm();
    this.db?.free();
    this.db = null;
    this.L = '';
    this.buckets.clear();
    let note: string | null = null;
    if (store) {
      try {
        this.db = await RelateDb.open(`opfs://${store}`);
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        note = /lock|access handle|NoModificationAllowed|InvalidState/i.test(why)
          ? 'This workspace is open in another tab, so this tab runs in memory.'
          : 'This browser cannot open an OPFS store, so this tab runs in memory.';
      }
    }
    const persistent = this.db !== null;
    this.db ??= new RelateDb();
    if (persistent && clear) this.db.reset();
    const restored = persistent && num(this.run('Workspace Check', 'MATCH (n) RETURN count(n) AS n').rows[0]?.n) > 0;
    // A restored ICIJ store has no :SENT edges; its flow filter is "any link", as loadIcijBundle sets it.
    this.flow = !restored || num(this.run('Workspace Flow', 'MATCH ()-[t:SENT]->() WITH t LIMIT 1 RETURN count(t) AS n').rows[0]?.n) > 0 ? ':SENT' : '';
    this.lastRun = null;
    return { mode: persistent ? 'opfs' : 'memory', store: persistent ? store : null, restored, note };
  }

  /** Load a bundle as one transaction, so a reload never finds a half-imported store. */
  importBundle(kind: 'mule' | 'icij', bundle: any): { loadMs: number; nodes: number; edges: number } {
    if (!this.db) throw new Error('RelateDB not initialized');
    // Id indexes first, on the empty store: each judgment looks its target up by id, and a scan per judgment
    // made a 2,777-stamp case take a minute to open.
    const labels =
      kind === 'icij'
        ? Array.from(new Set(((bundle.nodes ?? []) as Array<{ label?: unknown }>).map((n) => ident(n.label, 'Node'))))
        : ['Account', 'Device', 'IPSubnet'];
    const all = Array.from(new Set([...labels, 'Judgment']));
    for (const l of all) this.mustExecute(`CREATE INDEX ${l.toLowerCase()}_id IF NOT EXISTS FOR (n:${l}) ON (n.id)`, {});
    this.L = `:${all.join('|')}`;
    this.db.begin();
    try {
      const stats = kind === 'icij' ? this.loadIcijBundle(bundle) : this.loadMuleBundle(bundle);
      const judged = this.loadJudgments(bundle.judgments ?? []);
      if (judged.skipped > 0) console.warn(`${judged.skipped} judgment(s) name a target that is not in this case; skipped.`);
      this.db.commit();
      return stats;
    } catch (err) {
      this.db.rollback();
      throw err;
    }
  }

  /** Read what the analyst did in a restored store, so the UI matches it. */
  workspaceState(): WorkspaceState {
    const row = this.run(
      'Workspace Restore',
      `OPTIONAL MATCH (a)-[:SAME_AS]->(b)
OPTIONAL MATCH (mj:Judgment {id: 'MERGE-' + a.id + '-' + b.id})
WITH collect(DISTINCT [a.id, b.id, mj.reach_a_before, mj.reach_a_after, mj.reach_b_before, mj.reach_b_after]) AS merges
OPTIONAL MATCH (f:Judgment {actor: 'analyst-feedback'})-[:DECIDED]->(fa)
WITH merges, collect(DISTINCT [fa.id, f.status]) AS feedback
OPTIONAL MATCH (z:Judgment {actor: 'analyst-freeze'})-[:DECIDED]->(za)
WITH merges, feedback, head(collect(za.id)) AS frozen
RETURN merges, feedback, frozen,
  EXISTS { MATCH ()-[:SENT {tx_id: 'SMURF-1'}]->() } AS smurfed,
  EXISTS { MATCH (:Account {id: 'MULE-GHOST'}) } AS extraHop,
  EXISTS { MATCH ()-[t:SENT]->() WHERE t.evasion_delay IS NOT NULL } AS delayed,
  EXISTS { MATCH (:Device {id: 'DEV-BURNER-99'}) } AS burnerDevice`,
    ).rows[0] ?? {};
    const pairs = (v: unknown) => ((v as unknown[][] | null) ?? []).filter((p) => p[0] != null).map((p) => [String(p[0]), String(p[1])] as [string, string]);
    const merges = ((row.merges as unknown[][] | null) ?? [])
      .filter((p) => p[0] != null)
      .map((p) => ({
        aId: String(p[0]),
        bId: String(p[1]),
        unlock: p[2] == null ? undefined : { reachABefore: num(p[2]), reachAAfter: num(p[3]), reachBBefore: num(p[4]), reachBAfter: num(p[5]) },
      }));
    return {
      merges,
      feedback: pairs(row.feedback) as Array<[string, FeedbackStatus]>,
      frozen: row.frozen == null ? null : String(row.frozen),
      evasion: {
        smurfed: row.smurfed === true,
        extraHop: row.extraHop === true,
        delayed: row.delayed === true,
        burnerDevice: row.burnerDevice === true,
      },
    };
  }

  /** An id index per label (id lookups go through `this.L`), plus one full-text index over every searchable label. */
  ensureIndexes(): QueryRun {
    const labels = this.run('Store Labels', 'MATCH (n) RETURN DISTINCT labels(n)[0] AS l').rows
      .map((r) => ident(r.l, ''))
      .filter(Boolean);
    // Judgment is in even before the first stamp: a board or a stamp looks judgments up by id later.
    const all = Array.from(new Set([...labels, 'Judgment']));
    for (const l of all) this.mustExecute(`CREATE INDEX ${l.toLowerCase()}_id IF NOT EXISTS FOR (n:${l}) ON (n.id)`, {});
    this.L = `:${all.join('|')}`;
    const searchable = labels.filter((l) => l !== 'Judgment');
    return this.run(
      'Create Full-Text Index',
      `CREATE FULLTEXT INDEX ${SEARCH_INDEX} IF NOT EXISTS FOR (n:${searchable.join('|') || 'Account'}) ON EACH [n.id, n.name, n.holder_name]`,
    );
  }

  /** One statement under Relate's read access mode: a write is refused by the engine, not by a keyword filter. */
  runRead(label: string, cypher: string, params?: Record<string, unknown>): QueryRun {
    return this.run(label, cypher, params, true);
  }

  run(label: string, cypher: string, params?: Record<string, unknown>, readOnly = false): QueryRun {
    if (!this.db) throw new Error('RelateDB not initialized');
    const t0 = performance.now();
    const raw = this.db.execute(cypher, params ? JSON.stringify(params) : null, readOnly ? { readOnly: true } : null);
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
           kind: r.kind,
           account_age_days: r.account_age_days,
           is_laundering_gt: r.is_laundering_ground_truth,
           total_in: r.total_in,
           total_out: r.total_out,
           synthetic: coalesce(r.synthetic, false)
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
           status: r.status,
           ts: r.ts,
           ts_str: r.ts_str,
           is_laundering: r.is_laundering,
           synthetic: coalesce(r.synthetic, false)
         }]->(b)`,
        { rows: txs.slice(i, i + 300) },
      );
    }

    // Non-money links: synthetic device / IP links, and analyst [:SAME_AS] merges from an exported case.
    for (const [accId, rel, targetId] of infra) {
      const rtype = ident(rel, 'LINKED_TO');
      this.mustExecute(
        `MATCH (a:Account {id: $accId}), (x {id: $targetId}) WHERE NOT x:Judgment
         CREATE (a)-[:${rtype} {synthetic: ${rtype === 'SAME_AS' ? 'false' : 'true'}}]->(x)`,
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
  /**
   * Stream a transaction CSV of any size into the store, in batches: the file is never one string, and its rows are
   * never all in memory. `holders` (id and holder name) feeds the Merger's name candidates, which compare every
   * pair of names: it is empty above NAME_CANDIDATE_LIMIT accounts.
   */
  async loadTransactionCsv(
    file: Blob,
    mapping: ColumnMapping,
    defaultCurrency = '',
  ): Promise<{ loadMs: number; nodes: number; edges: number; skipped: number; errors: string[]; holders: Array<{ id: string; name: string }> }> {
    if (!this.db) throw new Error('RelateDB not initialized');
    const t0 = performance.now();
    // Each edge finds its two accounts by id: without this index every lookup scans all accounts.
    this.mustExecute('CREATE INDEX account_id IF NOT EXISTS FOR (a:Account) ON (a.id)', {});
    this.mustExecute('CREATE INDEX device_id IF NOT EXISTS FOR (d:Device) ON (d.id)', {});
    this.mustExecute('CREATE INDEX location_id IF NOT EXISTS FOR (l:Location) ON (l.id)', {});
    const holders = new Map<string, string>();
    const illicit = new Set<string>();
    const devices = new Set<string>();
    const locations = new Set<string>();
    const usedDeviceEdges = new Set<string>();
    const atLocationEdges = new Set<string>();
    let edges = 0;
    const res = await streamTransactionFile(file, mapping, (rows) => {
      const accounts: Array<{ id: string; holder_name: string; kind: string | null }> = [];
      const marked: string[] = [];
      const newDevices: Array<{ id: string }> = [];
      const newLocations: Array<{ id: string }> = [];
      const devLinks: Array<{ account_id: string; device_id: string; ts: number }> = [];
      const locLinks: Array<{ account_id: string; location_id: string; ip_prefix: string | null; ts: number }> = [];

      const addAccount = (id: string, name: string | undefined, flag: string | undefined, kind: string | undefined) => {
        if (flag && /^(true|1|yes)$/i.test(flag) && !illicit.has(id)) {
          illicit.add(id);
          marked.push(id);
        }
        if (holders.has(id)) return;
        holders.set(id, name || id);
        accounts.push({ id, holder_name: name || id, kind: kind || null });
      };

      const addDevice = (accountId: string, deviceId: string | undefined, ts: number) => {
        if (!deviceId) return;
        if (!devices.has(deviceId)) {
          devices.add(deviceId);
          newDevices.push({ id: deviceId });
        }
        const edgeKey = `${accountId}|${deviceId}`;
        if (!usedDeviceEdges.has(edgeKey)) {
          usedDeviceEdges.add(edgeKey);
          devLinks.push({ account_id: accountId, device_id: deviceId, ts });
        }
      };

      const addLocation = (accountId: string, locationId: string | undefined, ipPrefix: string | undefined, ts: number) => {
        if (!locationId) return;
        if (!locations.has(locationId)) {
          locations.add(locationId);
          newLocations.push({ id: locationId });
        }
        const edgeKey = `${accountId}|${locationId}`;
        if (!atLocationEdges.has(edgeKey)) {
          atLocationEdges.add(edgeKey);
          locLinks.push({ account_id: accountId, location_id: locationId, ip_prefix: ipPrefix ?? null, ts });
        }
      };

      for (const r of rows) {
        addAccount(r.from_id, r.holder_from, r.illicit_from, r.kind_from);
        addAccount(r.to_id, r.holder_to, r.illicit_to, r.kind_to);
        addDevice(r.from_id, r.device_from, r.ts);
        addDevice(r.to_id, r.device_to, r.ts);
        addLocation(r.from_id, r.location_from, r.ip_prefix, r.ts);
        addLocation(r.to_id, r.location_to, r.ip_prefix, r.ts);
      }

      if (accounts.length > 0) {
        this.mustExecute(
          `UNWIND $rows AS r
           CREATE (:Account {id: r.id, holder_name: r.holder_name, kind: r.kind, source: 'file-upload'})`,
          { rows: accounts },
        );
      }
      if (marked.length > 0) {
        this.mustExecute('UNWIND $ids AS id MATCH (a:Account {id: id}) SET a.is_laundering_gt = true', { ids: marked });
      }
      if (newDevices.length > 0) {
        this.mustExecute('UNWIND $rows AS r CREATE (:Device {id: r.id})', { rows: newDevices });
      }
      if (newLocations.length > 0) {
        this.mustExecute('UNWIND $rows AS r CREATE (:Location {id: r.id})', { rows: newLocations });
      }
      this.mustExecute(
        `UNWIND $rows AS r
         MATCH (a:Account {id: r.from_id}), (b:Account {id: r.to_id})
         CREATE (a)-[:SENT {tx_id: r.tx_id, amount: r.amount, ts: r.ts, currency: r.currency, payment_format: r.payment_format, status: r.status}]->(b)`,
        {
          rows: rows.map((r) => ({
            tx_id: `TX-${++edges}`,
            from_id: r.from_id,
            to_id: r.to_id,
            amount: r.amount,
            ts: r.ts,
            currency: r.currency || defaultCurrency || null,
            payment_format: r.payment_format ?? 'Unknown',
            status: r.status ?? null,
          })),
        },
      );
      if (devLinks.length > 0) {
        this.mustExecute(
          `UNWIND $rows AS r
           MATCH (a:Account {id: r.account_id}), (d:Device {id: r.device_id})
           CREATE (a)-[:USED_DEVICE {first_seen: r.ts, last_seen: r.ts}]->(d)`,
          { rows: devLinks },
        );
      }
      if (locLinks.length > 0) {
        this.mustExecute(
          `UNWIND $rows AS r
           MATCH (a:Account {id: r.account_id}), (l:Location {id: r.location_id})
           CREATE (a)-[:AT_LOCATION {ip_prefix: r.ip_prefix, ts: r.ts}]->(l)`,
          { rows: locLinks },
        );
      }
    });
    return {
      loadMs: Number((performance.now() - t0).toFixed(1)),
      nodes: holders.size + devices.size + locations.size,
      edges: edges + usedDeviceEdges.size + atLocationEdges.size,
      skipped: res.skipped,
      errors: res.errors,
      holders: holders.size <= NAME_CANDIDATE_LIMIT ? Array.from(holders, ([id, name]) => ({ id, name })) : [],
    };
  }

  private mustExecute(cypher: string, params: Record<string, unknown>): void {
    const r = this.run('Bulk Load', cypher, params);
    if (r.error) throw new Error(r.error);
  }

  private reach(aId: string, bId: string): { a: number; b: number } {
    const row = this.run('Bounded 3-Hop Reach', reachCypher(this.L), { aId, bId }).rows[0] ?? {};
    return { a: num(row.reach_a), b: num(row.reach_b) };
  }

  /** Write [:SAME_AS] + (:Judgment), measuring bounded reach before and after; the judgment keeps the measurement. */
  merge(c: DuplicateCandidate): { run: QueryRun; unlock: MergeUnlock } {
    const before = this.reach(c.aId, c.bId);
    const run = this.run(
      'Entity Resolution Merge (:SAME_AS)',
      `MATCH (a${this.L} {id: $aId}), (b${this.L} {id: $bId})
CREATE (a)-[:SAME_AS {reason: $reason}]->(b)
CREATE (:Judgment {id: 'MERGE-' + $aId + '-' + $bId, actor: 'analyst-entity-merger', status: 'RESOLVED_DUPLICATE',
  note: $reason, cites: [$aId, $bId], created_at: $now})-[:DECIDED]->(a)
RETURN a.id AS a_id, b.id AS b_id`,
      { aId: c.aId, bId: c.bId, reason: c.reason, now: new Date().toISOString() },
    );
    const after = this.reach(c.aId, c.bId);
    this.run(
      'Record Merge Reach',
      `MATCH (j:Judgment {id: 'MERGE-' + $aId + '-' + $bId})
SET j.reach_a_before = $ab, j.reach_a_after = $aa, j.reach_b_before = $bb, j.reach_b_after = $ba`,
      { aId: c.aId, bId: c.bId, ab: before.a, aa: after.a, bb: before.b, ba: after.b },
    );
    this.lastRun = run;
    return {
      run,
      unlock: { reachABefore: before.a, reachAAfter: after.a, reachBBefore: before.b, reachBAfter: after.b },
    };
  }

  unmerge(c: DuplicateCandidate): QueryRun {
    return this.run(
      'Undo Entity Merge',
      `MATCH (a${this.L} {id: $aId})-[r:SAME_AS]-(b${this.L} {id: $bId})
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

  /** Ids of accounts the generator planted (`synthetic: true`), never real dataset rows. */
  plantedIds(): Set<string> {
    const r = this.run('Planted Calibration Accounts', `MATCH (a:Account {synthetic: true}) RETURN a.id AS id`);
    return new Set(r.rows.map((row) => String(row.id)));
  }

  applyEvasionMutation(key: EvasionMutation): QueryRun {
    const [label, cypher] = EVASION_MUTATIONS[key];
    return this.run(label, cypher);
  }

  /** Bounded 1..3 hop downstream reach + direct transfers through the target. */
  freezeBlast(tid: string): { run: QueryRun; blast: FreezeBlast } {
    const run = this.run(
      'Freeze Blast Radius (1..3 hops)',
      `MATCH (target${this.L} {id: $tid})
OPTIONAL MATCH (target)(()-[f${this.flow}]->() WHERE f.status IS NULL OR toLower(f.status) IN $moved){1,3}(downstream)
  WHERE NOT downstream:Judgment AND downstream <> target
WITH target, collect(DISTINCT downstream.id) AS cut_off
OPTIONAL MATCH (target)-[t${this.flow}]-(other) WHERE NOT other:Judgment AND (t.status IS NULL OR toLower(t.status) IN $moved)
RETURN size(cut_off) AS downstream_accounts, cut_off, count(t) AS direct_transfers_cut,
       round(coalesce(sum(t.amount), 0), 2) AS volume_halted`,
      { tid, moved: MOVED_STATUSES },
    );
    const row = run.rows[0] ?? {};
    return {
      run,
      blast: {
        downstreamAccounts: num(row.downstream_accounts),
        cutOffIds: ((row.cut_off as unknown[] | null) ?? []).map(String),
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
      `MATCH (a${this.L} {id: $aid}) WHERE NOT a:Judgment
OPTIONAL MATCH (old:Judgment {actor: 'analyst-feedback'})-[:DECIDED]->(a)
DETACH DELETE old
WITH DISTINCT a
UNWIND CASE WHEN $status IS NULL THEN [] ELSE [$status] END AS s
CREATE (:Judgment {id: 'FB-' + a.id, actor: 'analyst-feedback', status: s, created_at: $now})-[:DECIDED]->(a)
RETURN a.id AS account_id, s AS status`,
      { aid: accountId, status, now: new Date().toISOString() },
    );
    if (run.error) throw new Error(run.error);
    return run;
  }
  /** Full-text search (fuzzy, ranked) over ids and names; falls back to CONTAINS if the index call fails or finds nothing. */
  searchNodes(query: string): NodeHit[] {
    const lucene = fulltextQuery(query);
    if (lucene) {
      const ft = this.run(
        `Full-Text Search: ${lucene}`,
        `CALL db.index.fulltext.queryNodes('${SEARCH_INDEX}', $q) YIELD node, score
WHERE NOT node:Judgment
RETURN node.id AS id, labels(node)[0] AS type, coalesce(node.holder_name, node.name, node.id) AS label,
       coalesce(node.is_laundering_gt, false) AS gt, score
ORDER BY score DESC, id LIMIT 8`,
        { q: lucene },
      );
      if (!ft.error && ft.rows.length > 0) {
        return ft.rows.map((r) => ({ id: String(r.id), label: String(r.label), type: String(r.type), groundTruth: r.gt === true, score: num(r.score) }));
      }
    }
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

  /** Freeze is an audited act: one (:Judgment {actor: 'analyst-freeze'}) on the frozen node; `null` unfreezes. */
  setFreeze(id: string | null): QueryRun {
    const run = this.run(
      id ? 'Freeze Node (:Judgment)' : 'Unfreeze Node',
      `OPTIONAL MATCH (old:Judgment {actor: 'analyst-freeze'})
DETACH DELETE old
WITH count(*) AS cleared
UNWIND CASE WHEN $id IS NULL THEN [] ELSE [$id] END AS fid
MATCH (n${this.L} {id: fid}) WHERE NOT n:Judgment
CREATE (j:Judgment {id: 'FREEZE-' + n.id, actor: 'analyst-freeze', status: 'FROZEN', created_at: $now})-[:DECIDED]->(n)
RETURN j.id AS judgment_id, n.id AS frozen_id`,
      { id, now: new Date().toISOString() },
    );
    if (run.error) throw new Error(run.error);
    return run;
  }

  /** Every (:Judgment) in the case, or only those on `targetId`; agent judgments first. */
  judgments(targetId: string | null = null): CaseJudgment[] {
    const run = this.run(
      targetId ? 'Judgments on Node' : 'Case Judgments',
      `MATCH (j:Judgment)-[:DECIDED]->(t)
WHERE $tid IS NULL OR t.id = $tid
RETURN j.id AS id, j.actor AS actor, j.status AS status, j.note AS note, j.cites AS cites,
       t.id AS target_id, j.created_at AS created_at, properties(j) AS props
ORDER BY CASE WHEN j.actor STARTS WITH 'agent:' THEN 0 ELSE 1 END, j.id`,
      { tid: targetId },
    );
    return run.rows.map(rowToJudgment);
  }

  /** One judgment by its id, with its target. */
  judgment(id: string): CaseJudgment | null {
    const row = this.run(
      'Judgment Detail',
      `MATCH (j:Judgment {id: $id}) OPTIONAL MATCH (j)-[:DECIDED]->(t)
RETURN j.id AS id, j.actor AS actor, j.status AS status, j.note AS note, j.cites AS cites,
       t.id AS target_id, j.created_at AS created_at, properties(j) AS props LIMIT 1`,
      { id },
    ).rows[0];
    return row ? rowToJudgment(row) : null;
  }

  /** Write `judgments` from a case file as (:Judgment)-[:DECIDED]->(target). Targets missing from the case are skipped. */
  loadJudgments(judgments: CaseJudgment[]): { created: number; skipped: number } {
    if (judgments.length === 0) return { created: 0, skipped: 0 };
    const run = this.run(
      'Open Case: Judgments',
      `UNWIND $rows AS r
MATCH (t${this.L} {id: r.target_id}) WHERE NOT t:Judgment
CREATE (j:Judgment {id: r.id, actor: r.actor, status: r.status, note: r.note, cites: r.cites, created_at: r.created_at})-[:DECIDED]->(t)
SET j += r.extra
RETURN count(*) AS created`,
      {
        rows: judgments.map((j) => ({
          id: j.id, actor: j.actor, status: j.status, target_id: j.target_id,
          note: j.note ?? null, cites: j.cites ?? [], created_at: j.created_at ?? null, extra: extraProps(j),
        })),
      },
    );
    if (run.error) throw new Error(run.error);
    const created = num(run.rows[0]?.created);
    return { created, skipped: judgments.length - created };
  }

  /**
   * The current graph as a case file in the bundle format it was opened in, plus every (:Judgment).
   * Transaction cases put [:SAME_AS] merges in `infra_links`; ownership cases put them in `relationships`.
   */
  exportCase(kind: 'mule' | 'icij', meta: Record<string, unknown>): Record<string, unknown> {
    const rows = (label: string, cypher: string) => {
      const r = this.run(label, cypher);
      if (r.error) throw new Error(`${label}: ${r.error}`);
      return r.rows;
    };
    const exportMeta = { ...meta, exported_at: new Date().toISOString(), exported_by: 'redstring-browser' };
    const judgments = this.judgments();
    if (kind === 'icij') {
      return {
        meta: exportMeta,
        nodes: rows('Export: Nodes', `MATCH (n) WHERE NOT n:Judgment
RETURN n.id AS id, labels(n)[0] AS label, n.name AS name, n.jurisdiction AS jurisdiction, n.countries AS countries, n.source AS source ORDER BY id`),
        relationships: rows('Export: Relationships', `MATCH (a)-[r]->(b) WHERE NOT a:Judgment AND NOT b:Judgment
RETURN a.id AS from_id, b.id AS to_id, type(r) AS type ORDER BY from_id, to_id, type`),
        judgments,
      };
    }
    return {
      meta: exportMeta,
      accounts: rows('Export: Accounts', `MATCH (a:Account)
RETURN a.id AS id, a.bank_id AS bank_id, a.holder_name AS holder_name, a.kind AS kind, a.account_age_days AS account_age_days,
       coalesce(a.is_laundering_gt, false) AS is_laundering_ground_truth, a.total_in AS total_in, a.total_out AS total_out,
       coalesce(a.synthetic, false) AS synthetic ORDER BY id`),
      transactions: rows('Export: Transactions', `MATCH (a:Account)-[t:SENT]->(b:Account)
RETURN t.tx_id AS tx_id, a.id AS from_id, b.id AS to_id, t.amount AS amount, t.currency AS currency,
       t.payment_format AS payment_format, t.status AS status, t.ts AS ts, t.ts_str AS ts_str, coalesce(t.is_laundering, false) AS is_laundering,
       coalesce(t.synthetic, false) AS synthetic ORDER BY ts, tx_id`),
      devices: rows('Export: Devices', `MATCH (d:Device) RETURN d.id AS id, d.os AS os, d.model AS model, coalesce(d.synthetic, false) AS synthetic ORDER BY id`),
      ips: rows('Export: IP Subnets', `MATCH (x:IPSubnet) RETURN x.cidr AS cidr, x.country AS country, x.vpn_proxy AS vpn_proxy, coalesce(x.synthetic, false) AS synthetic ORDER BY cidr`),
      infra_links: rows('Export: Links', `MATCH (a:Account)-[r]->(x) WHERE NOT x:Judgment AND type(r) <> 'SENT'
RETURN a.id AS a, type(r) AS rel, x.id AS x ORDER BY a, rel, x`).map((r) => [String(r.a), String(r.rel), String(r.x)]),
      judgments,
    };
  }

  /** Ids within `hops` (1-3) of a node, audit nodes excluded, the node itself included. */
  reachIds(id: string, hops = 3): string[] {
    const h = Math.min(3, Math.max(1, Math.round(hops)));
    const run = this.run(
      `Reach ≤ ${h} Hops`,
      `MATCH (a${this.L} {id: $id}) OPTIONAL MATCH (a)-[*1..${h}]-(n) WHERE NOT n:Judgment
RETURN a.id AS self, collect(DISTINCT n.id) AS ids`,
      { id },
    );
    const row = run.rows[0];
    return row ? [String(row.self), ...((row.ids as unknown[] | null) ?? []).map(String).filter((x) => x !== String(row.self))] : [];
  }

  /** Every 1-hop neighbor id of a node, any relationship type, audit nodes excluded. */
  /**
   * What the board draws for `ids`: every link between two of them, plus at most `context / ids.length` (at least 2)
   * other links per node, so one hub cannot use up the whole board and push the other nodes' links off it.
   */
  boardProjection(ids: string[], context = 360): QueryRun {
    return this.run(
      'Subgraph Projection',
      `UNWIND $ids AS nid
MATCH (a${this.L} {id: nid})
CALL (a) {
  MATCH (a)-[r]-(b) WHERE b.id IN $ids RETURN r, b
  UNION ALL
  MATCH (a)-[r]-(b) WHERE NOT b.id IN $ids WITH r, b LIMIT $per RETURN r, b
}
RETURN a.id AS a_id, labels(a)[0] AS a_type, coalesce(a.holder_name, a.name, a.id) AS a_label,
       coalesce(a.is_laundering_gt, false) AS a_gt, a.actor AS a_actor,
       EXISTS { (:Judgment {status: 'SUSPECTED'})-[:DECIDED]->(a) } AS a_suspected,
       b.id AS b_id, labels(b)[0] AS b_type, coalesce(b.holder_name, b.name, b.id) AS b_label,
       coalesce(b.is_laundering_gt, false) AS b_gt, b.actor AS b_actor,
       EXISTS { (:Judgment {status: 'SUSPECTED'})-[:DECIDED]->(b) } AS b_suspected,
       type(r) AS r_type, r.amount AS amt, r.ts AS ts, r.ts_str AS ts_str,
       startNode(r).id AS s_id, endNode(r).id AS e_id`,
      { ids, per: Math.max(2, Math.floor(context / Math.max(ids.length, 1))) },
    );
  }

  neighborIds(id: string): string[] {
    const run = this.run(
      'Expand +1 Hop',
      `MATCH (a${this.L} {id: $id})--(b) WHERE NOT b:Judgment RETURN DISTINCT b.id AS id LIMIT 60`,
      { id },
    );
    return run.rows.map((r) => String(r.id));
  }

  /** Every relationship type except the audit link [:DECIDED], as `A|B` for a typed pattern. */
  private pathTypes(): string {
    const types = this.run('Relationship Types', 'CALL db.relationshipTypes() YIELD relationshipType RETURN collect(relationshipType) AS t')
      .rows[0]?.t as unknown[] | undefined;
    return (types ?? []).map(String).filter((t) => t !== 'DECIDED').map((t) => ident(t, '')).filter(Boolean).join('|') || 'SENT';
  }

  /** Undirected bounded shortest path, ignoring (:Judgment) audit nodes. */
  shortestPath(from: string, to: string): { run: QueryRun; ids: string[] } {
    const run = this.run(
      'Find Connection (Shortest Path)',
      // Judgments hang off the graph by [:DECIDED] only, so leaving that type out keeps them off the path. Binding both ends
      // first, then a typed search, is what keeps this fast: a node filter on the path or a label list on the ends made the
      // search explore the whole 88k-account graph and never return.
      `MATCH (a${this.L} {id: $from}), (b${this.L} {id: $to})
MATCH p = SHORTEST 1 (a)-[:${this.pathTypes()}]-{1,6}(b)
RETURN [n IN nodes(p) | n.id] AS ids, length(p) AS hops`,
      { from, to },
    );
    return { run, ids: ((run.rows[0]?.ids as unknown[] | undefined) ?? []).map(String) };
  }

  /** Threshold-driven structural search. Every threshold is a query parameter, none is hard-coded. */
  findPattern(mode: PatternMode, p: PatternParams, timed = true): { run: QueryRun; rows: PatternRow[] } {
    const F = this.flow;
    const head = `RETURN a.id AS id, labels(a)[0] AS type, coalesce(a.holder_name, a.name, a.id) AS label,
       coalesce(a.is_laundering_gt, false) AS gt`;
    let title: string;
    let cypher: string;
    let params: Record<string, unknown>;
    let fmt: (r: Record<string, unknown>) => [metric: string, detail: string];
    /** Hubs and Cycles run per bucket (runBucketed); the merged rows are ranked again by this, then by id. */
    let rank: ((r: Record<string, unknown>) => number) | null = null;
    if (mode === 'passthrough') {
      title = timed ? `Pass-Through ≥ ${p.minPassPct}%, ≤ ${p.maxDelayMin} min` : `Pass-Through ≥ ${p.minPassPct}%`;
      params = { minRatio: p.minPassPct / 100, maxDelay: p.maxDelayMin * 60 };
      // Per account, like Hubs. Each account's inbound and outbound transfers are read once, as lists; the relay
      // pairs (inbound then outbound within $maxDelay, to another party) are counted over the lists. Matching a
      // pattern per pair re-reads the outbound transfers for every inbound one: 2.5 times slower on a 2M-transfer graph.
      // ponytail: inbound x outbound comparisons per account (about 90 s on 2M transfers); count in time order
      // with two moving indexes over sorted lists if that must get faster.
      cypher = `MATCH (a) WHERE id(a) % $buckets = $bucket AND NOT a:Judgment
  AND EXISTS { (a)<-[${F}]-() } AND EXISTS { (a)-[${F}]->() }
CALL (a) {
  MATCH (s)-[i${F}]->(a) WHERE NOT s:Judgment
  RETURN sum(coalesce(i.amount, 1)) AS total_in, collect(coalesce(i.ts, 0)) AS its, collect(s.id) AS iss
}
CALL (a) {
  MATCH (a)-[o${F}]->(d) WHERE NOT d:Judgment
  RETURN sum(coalesce(o.amount, 1)) AS total_out, collect(coalesce(o.ts, 0)) AS ots, collect(d.id) AS ods
}
WITH a, its, iss, ots, ods, toFloat(total_out) / total_in AS ratio
WHERE ratio >= $minRatio AND ratio <= 1.1
WITH a, ratio, [k IN range(0, size(ots) - 1) |
  [j IN range(0, size(its) - 1) WHERE its[j] <= ots[k] AND ots[k] - its[j] <= $maxDelay AND iss[j] <> ods[k] | ots[k] - its[j]]] AS gaps
WITH a, ratio, reduce(n = 0, g IN gaps | n + size(g)) AS relays,
     reduce(m = null, g IN gaps | reduce(mm = m, x IN g | CASE WHEN mm IS NULL OR x < mm THEN x ELSE mm END)) AS fastest
WHERE relays > 0
${head}, relays, fastest, round(ratio * 100) AS pct, ratio
ORDER BY relays DESC, ratio DESC, a.id LIMIT 25`;
      // ratio is at most 1.1, so relays * 10 + ratio ranks by relays first, then by ratio, as the ORDER BY does.
      rank = (r) => num(r.relays) * 10 + num(r.ratio);
      const relays = (r: Record<string, unknown>) => `${num(r.relays)} relay${num(r.relays) === 1 ? '' : 's'}`;
      fmt = (r) => [`${num(r.pct)}%`, timed ? `${relays(r)} · fastest ${Math.round(num(r.fastest) / 60)} min` : relays(r)];
    } else if (mode === 'hubs') {
      title = `Hubs ≥ ${p.minConnections} Connections`;
      params = { minConn: p.minConnections };
      // Per account, so each aggregate is one account's links; one aggregate over every account of a 2M-transfer
      // graph passes Relate's 256 MB value limit. The link count only skips accounts that cannot reach $minConn.
      cypher = `MATCH (a) WHERE id(a) % $buckets = $bucket AND NOT a:Judgment
  AND COUNT { (a)-[${F}]-() } >= $minConn
CALL (a) {
  MATCH (a)-[r${F}]-(b) WHERE NOT b:Judgment AND a.id <> b.id
  RETURN count(DISTINCT b) AS degree, count(r) AS links, sum(CASE WHEN startNode(r) = a THEN 1 ELSE 0 END) AS out_links
}
WITH a, degree, links, out_links WHERE degree >= $minConn
${head}, degree, links - out_links AS in_links, out_links
ORDER BY degree DESC, a.id LIMIT 25`;
      rank = (r) => num(r.degree);
      fmt = (r) => [String(num(r.degree)), `${num(r.in_links)} in · ${num(r.out_links)} out`];
    } else {
      // Quantifier bounds cannot be parameters, so the slider value is clamped to an int literal.
      const hops = Math.min(5, Math.max(2, Math.round(p.maxLoopHops)));
      title = timed ? `Cycles ≤ ${hops} Hops, ≤ ${p.loopWindowMin} min` : `Cycles ≤ ${hops} Hops`;
      // The supernode ids, found once: checking a link count at every step of the search costs 20 times more.
      const sup = this.run(
        `Cycles: Supernodes (> ${SUPERNODE_LINKS} links)`,
        `MATCH (s) WHERE NOT s:Judgment AND COUNT { (s)-[${F}]-() } > $maxLinks RETURN collect(s.id) AS ids`,
        { maxLinks: SUPERNODE_LINKS },
      );
      if (sup.error) return { run: sup, rows: [] };
      params = { window: p.loopWindowMin * 60, supernodes: sup.rows[0]?.ids ?? [] };
      // Per account, like Hubs. A loop needs a way out and a way back, so other accounts never start a path search.
      // Two cuts keep the search small on a dense graph without changing which loops count:
      // - every link of a loop inside the window is within the window of the loop's first link (r0);
      // - a loop never passes a supernode (more than SUPERNODE_LINKS links), as Auto-Walk never steps onto one.
      cypher = `MATCH (a) WHERE id(a) % $buckets = $bucket AND NOT a:Judgment
  AND EXISTS { (a)-[${F}]->() } AND EXISTS { (a)<-[${F}]-() } AND NOT a.id IN $supernodes
CALL (a) {
  MATCH p = (a)-[r0${F}]->(x WHERE NOT x.id IN $supernodes)
            (()-[r${F} WHERE abs(coalesce(r.ts, 0) - coalesce(r0.ts, 0)) <= $window]->(m WHERE NOT m.id IN $supernodes)){1,${hops - 1}}(a)
  WITH length(p) AS hops, [r IN relationships(p) | coalesce(r.ts, 0)] AS tss
  WITH hops, reduce(hi = tss[0], t IN tss | CASE WHEN t > hi THEN t ELSE hi END)
            - reduce(lo = tss[0], t IN tss | CASE WHEN t < lo THEN t ELSE lo END) AS span
  WHERE span <= $window
  RETURN count(*) AS loops, min(hops) AS shortest, min(span) AS tightest
}
WITH a, loops, shortest, tightest WHERE loops > 0
${head}, loops, shortest, tightest
ORDER BY loops DESC, a.id LIMIT 25`;
      rank = (r) => num(r.loops);
      fmt = (r) => [String(num(r.loops)), `shortest ${num(r.shortest)} hops${timed ? ` · within ${Math.round(num(r.tightest) / 60)} min` : ''}`];
    }
    let run: QueryRun;
    if (rank) {
      const merged = this.runBucketed(mode, title, cypher, params);
      const by = rank;
      const rows = [...merged.rows].sort((x, y) => by(y) - by(x) || (String(x.id) < String(y.id) ? -1 : String(x.id) > String(y.id) ? 1 : 0)).slice(0, 25);
      run = { ...merged, rows };
    } else {
      run = this.run(title, cypher, params);
    }
    return {
      run,
      rows: run.rows.map((r) => {
        const [metric, detail] = fmt(r);
        return { id: String(r.id), label: String(r.label), type: String(r.type), metric, detail, groundTruth: r.gt === true };
      }),
    };
  }

  /**
   * Graph-walking cursor: from a seed, follow the single most suspicious real edge per hop,
   * queried live from RelateDB. Every score is a named rule; runner-up branches are kept for the analyst.
   */
  /** Successful money transfers out of and into one account. */
  moneyDegree(id: string): { out: number; in: number } {
    const r = this.run(
      'Money In / Out',
      `MATCH (a${this.L} {id: $id})
RETURN COUNT { (a)-[o:SENT]->() WHERE o.status IS NULL OR toLower(o.status) IN $moved } AS out,
       COUNT { (a)<-[i:SENT]-() WHERE i.status IS NULL OR toLower(i.status) IN $moved } AS in`,
      { id, moved: MOVED_STATUSES },
    ).rows[0];
    return { out: num(r?.out), in: num(r?.in) };
  }

  runGraphWalk(seedId: string, maxHops = 5, maxDegree = 200): WalkResult {
    const t0 = performance.now();
    const probe = this.run('Graph-Walking Cursor: Mode', `MATCH ()-[t:SENT]->() WITH t LIMIT 1 RETURN count(t) AS n`);
    const mode: WalkResult['mode'] = num(probe.rows[0]?.n) > 0 ? 'transaction' : 'ownership';
    const seedRow = this.run(
      'Graph-Walking Cursor: Seed',
      `MATCH (a${this.L} {id: $id}) RETURN coalesce(a.holder_name, a.name, a.id) AS label LIMIT 1`,
      { id: seedId },
    ).rows[0];
    const seedLabel = String(seedRow?.label ?? seedId);

    const labels = new Map<string, string>([[seedId, seedLabel]]);
    const visited = [seedId];
    const steps: WalkStep[] = [];
    let current = seedId;
    let tIn: number | undefined;
    let amtIn: number | undefined;

    for (let hop = 1; hop <= maxHops; hop++) {
      const runs: QueryRun[] = [];
      const q = (label: string, cypher: string, params: Record<string, unknown>) => {
        const r = this.run(label, cypher, params);
        if (r.error) throw new Error(`${label}: ${r.error}`);
        runs.push(r);
        return r.rows;
      };
      const candidates =
        mode === 'transaction'
          ? this.walkTransactionHop(q, current, visited, maxDegree, tIn, amtIn, hop >= 2 && steps.every((st) => st.chosen?.edgeType === 'SENT'))
          : this.walkOwnershipHop(q, current, visited, maxDegree);
      candidates.forEach((c) => labels.set(c.toId, c.toLabel));

      const live = candidates.filter((c) => !c.skippedReason && c.score > 0).sort(byScore);
      const chosen = live[0] ?? null;
      // Backtracks to accounts already walked are noise for the analyst; real skips (supernode, benign, backward) stay visible.
      const alternatives = [...live.slice(1, 4), ...candidates.filter((c) => c.skippedReason && c.skippedReason !== 'Already on this walk')].slice(0, 6);
      let stopReason: string | null = null;
      if (!chosen) {
        stopReason = candidates.some((c) => c.skippedReason?.startsWith('Supernode'))
          ? 'STOPPED_AT_SUPERNODE_OR_BENIGN'
          : 'NO_FORWARD_EDGES';
      } else if (chosen.reasons.some((r) => r.includes('cycle closed'))) {
        stopReason = 'CYCLE_CLOSED';
      } else if (chosen.sink) {
        stopReason = chosen.sink === NO_OUTFLOW ? 'END_OF_DATA' : 'REACHED_CASHOUT_SINK';
        chosen.reasons.push(`stop: ${chosen.toId} ${chosen.sink}`);
      } else if (hop === maxHops) {
        stopReason = 'MAX_HOPS_REACHED';
      }

      steps.push({
        hop,
        fromId: current,
        fromLabel: labels.get(current) ?? current,
        chosen: chosen && stripSink(chosen),
        alternatives: alternatives.map(stripSink),
        stopReason,
        cypher: runs.map((r) => `// ${r.label}\n${r.cypher}`).join('\n\n'),
        elapsedMs: Number(runs.reduce((s, r) => s + r.elapsedMs, 0).toFixed(2)),
      });
      if (!chosen || stopReason) break;
      if (!visited.includes(chosen.toId)) visited.push(chosen.toId);
      current = chosen.toId;
      if (chosen.ts !== undefined) tIn = chosen.ts;
      // A bridge hop moves no money, so the next hop has no inflow to measure dwell / retention against.
      amtIn = chosen.edgeType === 'SENT' ? chosen.amount : undefined;
    }

    const totalElapsedMs = Number((performance.now() - t0).toFixed(1));
    const walk: WalkResult = { seedId, seedLabel, mode, steps, visitedIds: visited, summary: '', totalElapsedMs };
    walk.summary = summarizeWalk(walk);
    const first = steps[0];
    const walkedCount = steps.filter((s) => s.chosen).length;
    this.lastRun = {
      label: `Graph-Walking Cursor (${walkedCount} hop${walkedCount === 1 ? '' : 's'})`,
      cypher: first?.cypher ?? '',
      elapsedMs: totalElapsedMs,
      rows: steps.map((s) => ({
        hop: s.hop,
        from: s.fromId,
        to: s.chosen?.toId ?? null,
        score: s.chosen?.score ?? null,
        reasons: s.chosen?.reasons ?? [],
        branches_inspected: s.alternatives.length,
        stop: s.stopReason,
      })),
      error: null,
    };
    return walk;
  }

  private walkTransactionHop(
    q: HopQuery,
    current: string,
    visited: string[],
    maxDegree: number,
    tIn: number | undefined,
    amtIn: number | undefined,
    /** A loop only counts when it is 2+ hops long and every hop so far moved money. */
    canCloseCycle: boolean,
  ): Sink[] {
    const sent = q('Walk: Outgoing :SENT', walkSentCypher(this.L), { cur: current });
    const moved = sent.filter((e) => movedMoney(e.status));
    const pairs = Array.from(new Map(moved.map((e) => [`${e.id}|${e.ts}`, { id: String(e.id), ts: e.ts == null ? null : num(e.ts) }])).values());
    const onward = new Set(
      pairs.length === 0
        ? []
        : q('Walk: Money Moves On', walkOnwardCypher(this.L), { pairs, moved: MOVED_STATUSES, window: ONWARD_WINDOW_SEC })
            .filter((r) => r.onward === true)
            .map((r) => `${r.id}|${r.ts}`),
    );
    const bridges = q('Walk: Red-String Bridges', walkBridgeCypher(this.L), { cur: current }).filter((b) => String(b.id) !== current);
    const ids = Array.from(new Set([...sent, ...bridges].map((r) => String(r.id))));
    if (ids.length === 0) return [];
    const stats = new Map(q('Walk: Target Degree + Whitelist', walkStatsCypher(this.L), { ids }).map((r) => [String(r.id), r]));

    const best = new Map<string, Sink>();
    for (const e of sent) {
      const id = String(e.id);
      const amount = e.amount == null ? undefined : num(e.amount);
      const ts = e.ts == null ? undefined : num(e.ts);
      const c: Sink = { toId: id, toLabel: id, edgeType: 'SENT', score: 0, reasons: [], amount, ts };
      if (e.ts_str != null) c.tsStr = String(e.ts_str);
      // A case without per-edge time: follow the flow, but never claim a time rule fired.
      const timed = ts !== undefined;
      const forward = !timed || tIn === undefined || ts >= tIn;
      if (forward) {
        c.score += 40;
        c.reasons.push(timed ? '+40 forward-in-time' : '+40 onward flow (no timestamps)');
      }
      if (tIn !== undefined && ts !== undefined && ts >= tIn) {
        c.dwellSec = ts - tIn;
        const ratio = amtIn && amount !== undefined ? amount / amtIn : undefined;
        if (ratio !== undefined) c.retentionPct = Math.round(ratio * 100);
        if (c.dwellSec <= 3600 && ratio !== undefined && ratio >= 0.5 && ratio <= 1.05) {
          c.score += 30;
          c.reasons.push(`+30 fast dwell ${fmtDwell(c.dwellSec)} (<60m), ${c.retentionPct}% retained`);
        }
      }
      if (visited.includes(id)) {
        if (forward && canCloseCycle) {
          c.score += 45;
          c.reasons.push(`+45 cycle closed back to ${id}`);
        } else {
          c.skippedReason = 'Already on this walk';
        }
      }
      if (!forward && !c.skippedReason) c.skippedReason = 'Backward in time';
      c.sink = CASHOUT_FORMATS.has(String(e.fmt ?? '')) ? `received a ${String(e.fmt)} transfer` : undefined;
      // Money that keeps moving is the trail; a cash-out ends it on purpose and scores the same.
      if (c.sink) {
        c.score += 25;
        c.reasons.push(`+25 cash-out (${String(e.fmt)})`);
      } else if (onward.has(`${id}|${e.ts == null ? null : num(e.ts)}`)) {
        c.score += 25;
        c.reasons.push(timed ? '+25 money moves on within 24h' : '+25 money moves on');
      }
      if (!movedMoney(e.status)) c.skippedReason = `${String(e.status)} transfer: no money moved`;
      const prev = best.get(id);
      if (!prev || byScore(c, prev) < 0 || (prev.skippedReason && !c.skippedReason)) best.set(id, c);
    }

    for (const b of bridges) {
      const id = String(b.id);
      const kind = String(b.kind);
      const via = b.via == null ? undefined : String(b.via);
      const reason = `+35 red-string bridge (${kind === 'SAME_AS' ? '[:SAME_AS]' : `shared :${kind} ${via}`})`;
      const c = best.get(id);
      if (c?.reasons.some((r) => r.startsWith('+35'))) continue;
      if (visited.includes(id)) {
        if (!c) best.set(id, { toId: id, toLabel: id, edgeType: kind === 'SAME_AS' ? 'SAME_AS' : kind, score: 35, reasons: [reason], via, skippedReason: 'Already on this walk' });
        continue;
      }
      if (c) {
        c.score += 35;
        c.reasons.push(reason);
        if (c.skippedReason === 'Backward in time') delete c.skippedReason;
      } else {
        best.set(id, { toId: id, toLabel: id, edgeType: kind === 'SAME_AS' ? 'SAME_AS' : `SHARED_${kind.toUpperCase()}`, score: 35, reasons: [reason], via });
      }
    }

    for (const c of best.values()) {
      const s = stats.get(c.toId);
      c.toLabel = String(s?.label ?? c.toId);
      const outDeg = num(s?.out_deg);
      const degree = outDeg + num(s?.in_deg);
      if (degree > maxDegree || s?.benign === true) {
        c.skippedReason = `Supernode / benign whitelist (${s?.benign === true ? 'WHITELISTED_BENIGN' : `degree ${degree} > ${maxDegree}`})`;
      }
      // Only money can reach a cash-out sink; a device / [:SAME_AS] jump to a quiet account is not one.
      if (outDeg === 0 && !c.sink && c.edgeType === 'SENT') c.sink = NO_OUTFLOW;
    }
    return Array.from(best.values());
  }

  private walkOwnershipHop(q: HopQuery, current: string, visited: string[], maxDegree: number): Sink[] {
    const best = new Map<string, Sink>();
    for (const r of q('Walk: Ownership Links', walkOwnershipCypher(this.L), { cur: current })) {
      const id = String(r.id);
      const rel = String(r.rel);
      const deg = num(r.deg);
      // ICIJ writes "Unknown" when the registry is blank; that is no jurisdiction, not a different one.
      const [ja, jb] = [String(r.ja), String(r.jb)].map((j) => (/^unknown$/i.test(j.trim()) ? '' : j.trim()));
      const c: Sink = { toId: id, toLabel: String(r.label), edgeType: rel, score: 0, reasons: [] };
      if (rel === 'SAME_AS') {
        c.score += 45;
        c.reasons.push('+45 [:SAME_AS] identity bridge');
      }
      if (ja && jb && ja !== jb) {
        c.score += 35;
        c.reasons.push(`+35 cross-jurisdiction (${ja} → ${jb})`);
      }
      if (deg >= 2 && deg <= 50) {
        c.score += 25;
        c.reasons.push(`+25 connector (degree ${deg})`);
      }
      if (visited.includes(id)) c.skippedReason = 'Already on this walk';
      else if (deg > maxDegree || r.benign === true) {
        c.skippedReason = `Supernode / benign whitelist (${r.benign === true ? 'WHITELISTED_BENIGN' : `degree ${deg} > ${maxDegree}`})`;
      }
      const prev = best.get(id);
      if (!prev || c.score > prev.score) best.set(id, c);
    }
    return Array.from(best.values());
  }

  /**
   * Run `cypher` once per bucket (`id(node) % $buckets = $bucket`), starting from the bucket count that last worked
   * for `key` on this store, and merge the rows. When Relate refuses a bucket for its value or nested-evaluation
   * limit, `before` runs again (a stamp clears its partial work there) and every bucket runs again with 4 times as
   * many buckets. Small cases stay one statement.
   */
  private runBucketed(key: string, label: string, cypher: string, params: Record<string, unknown>, before?: () => void): QueryRun {
    for (let buckets = this.buckets.get(key) ?? 1; ; buckets *= 4) {
      before?.();
      const runs: QueryRun[] = [];
      let refused = '';
      for (let bucket = 0; bucket < buckets && !refused; bucket++) {
        const r = this.run(label, cypher, { ...params, buckets, bucket });
        if (r.error && isRelateLimit(r.error) && buckets < MAX_BUCKETS) refused = r.error;
        else if (r.error) {
          this.lastRun = r;
          return r;
        } else runs.push(r);
      }
      if (refused) continue;
      this.buckets.set(key, buckets);
      const run: QueryRun = {
        label: buckets === 1 ? label : `${label} (${buckets} statements, id % ${buckets})`,
        cypher: runs[0].cypher,
        elapsedMs: Number(runs.reduce((sum, r) => sum + r.elapsedMs, 0).toFixed(2)),
        rows: runs.flatMap((r) => r.rows),
        error: null,
      };
      this.lastRun = run;
      return run;
    }
  }

  /** Accounts that dealt with convicted accounts, at the analyst's thresholds: the top `limit` over all buckets. */
  findExposure(p: ExposureParams, limit = 25): { run: QueryRun; rows: ExposureRow[] } {
    const run = this.runBucketed('exposure', `Convicted Exposure >= ${p.minConvicted} convicted, >= ${p.minTransfers} transfers`, EXPOSURE_FIND, { ...p, limit });
    if (run.error) throw new Error(run.error);
    const rows = run.rows
      .map((r) => ({
        id: String(r.id), label: String(r.label), type: String(r.type),
        convicted: num(r.convicted), transfers: num(r.transfers), amount: num(r.amount), counterparties: num(r.counterparties),
        convictedIds: ((r.convicted_ids as unknown[] | null) ?? []).map(String),
      }))
      // Each bucket is sorted; the merge sorts again by the same keys.
      .sort((a, b) => b.convicted - a.convicted || b.transfers - a.transfers || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, limit);
    return { run: { ...run, rows: run.rows.slice(0, limit) }, rows };
  }

  /** Account kinds in the store, for the Convicted Exposure filter. */
  accountKinds(): string[] {
    return this.run('Account Kinds', 'MATCH (a:Account) WHERE a.kind IS NOT NULL RETURN DISTINCT a.kind AS k ORDER BY k')
      .rows.map((r) => String(r.k));
  }

  /**
   * Stamp every match (not only the top 25) as (:Judgment {actor: 'rule:convicted-exposure', status: 'SUSPECTED'}),
   * after clearing the rule's earlier stamps. Cites hold the suspect and every convicted account it dealt with.
   */
  stampExposure(p: ExposureParams): { cleared: number; stamped: number; runs: QueryRun[] } {
    let cleared = -1;
    const clear = (): void => {
      const r = this.run('Convicted Exposure: Clear Old Stamps', EXPOSURE_CLEAR);
      if (r.error) throw new Error(r.error);
      // Only the first clear removes the analyst's older stamps; a retry clears this stamp's own partial buckets.
      if (cleared < 0) cleared = num(r.rows[0]?.cleared);
    };
    const run = this.runBucketed('exposure', 'Convicted Exposure: Stamp SUSPECTED', EXPOSURE_STAMP, { ...p, rule: exposureRule(p), now: new Date().toISOString() }, clear);
    if (run.error) throw new Error(run.error);
    return { cleared, stamped: run.rows.reduce((sum, r) => sum + num(r.stamped), 0), runs: [run] };
  }

  /** Detect the most common transfer currency in the loaded store (empty string if none). */
  detectCurrency(): string {
    const r = this.runRead(
      'Detect Currency',
      'MATCH ()-[t:SENT]->() WHERE t.currency IS NOT NULL AND t.currency <> "" RETURN t.currency AS c, count(*) AS n ORDER BY n DESC LIMIT 1',
    );
    return r.rows[0]?.c ? String(r.rows[0].c).trim().toUpperCase() : '';
  }

  /**
   * Explore 1, 2, or 3 hops from a seed account with plain-English hop summaries,
   * amount/status/hub filters, and shared Device/Location links.
   */
  exploreHops(seedId: string, opts: HopExploreOptions): HopExploreResult {
    const t0 = performance.now();
    const hops = opts.hops;
    const direction = opts.direction;
    const minAmount = opts.minAmount ?? 0;
    const maxAmount = opts.maxAmount ?? 0;
    const onlyCompleted = opts.onlyCompleted ?? false;
    const hideGateways = opts.hideGateways ?? true;
    const maxNodesPerHop = opts.maxNodesPerHop ?? 35;

    const pattern =
      direction === 'out'
        ? '(src:Account)-[r:SENT]->(dst:Account)'
        : direction === 'in'
          ? '(src:Account)<-[r:SENT]-(dst:Account)'
          : '(src:Account)-[r:SENT]-(dst:Account)';

    const visited = new Set<string>([seedId]);
    const hopByNodeId: Record<string, number> = { [seedId]: 0 };
    let frontier: string[] = [seedId];
    const layers: HopLayerSummary[] = [];
    const summary: string[] = [];
    let lastRun: QueryRun = { label: `Explore ${hops} Hop(s)`, cypher: '', elapsedMs: 0, rows: [], error: null };

    for (let h = 1; h <= hops; h++) {
      if (frontier.length === 0) break;
      const cypher = `UNWIND $frontier AS sid
MATCH ${pattern.replace('src:Account', 'src:Account {id: sid}')}
WHERE NOT dst.id IN $visited
  AND ($minAmt <= 0 OR coalesce(r.amount, 0) >= $minAmt)
  AND ($maxAmt <= 0 OR coalesce(r.amount, 0) <= $maxAmt)
  AND (NOT $onlyCompleted OR r.status IS NULL OR toLower(r.status) IN ['success', 'completed', 'settled'])
WITH dst, count(r) AS tx_count, sum(coalesce(r.amount, 0)) AS total_amt,
     coalesce(dst.is_laundering_gt, false) AS flagged
OPTIONAL MATCH (dst)-[degRel:SENT]-()
WITH dst, tx_count, total_amt, flagged, count(degRel) AS total_deg
WHERE NOT $hideGateways OR total_deg <= 200
RETURN dst.id AS id, tx_count, total_amt, flagged
ORDER BY flagged DESC, total_amt DESC, tx_count DESC
LIMIT $limit`;

      lastRun = this.runRead(`Explore Hop ${h} (${direction})`, cypher, {
        frontier,
        visited: Array.from(visited),
        minAmt: minAmount,
        maxAmt: maxAmount,
        onlyCompleted,
        hideGateways,
        limit: maxNodesPerHop,
      });

      const nextFrontier: string[] = [];
      let layerTransfers = 0;
      let layerAmount = 0;
      let layerFlagged = 0;

      for (const row of lastRun.rows) {
        const id = String(row.id);
        if (visited.has(id)) continue;
        visited.add(id);
        hopByNodeId[id] = h;
        nextFrontier.push(id);
        layerTransfers += num(row.tx_count);
        layerAmount += num(row.total_amt);
        if (row.flagged) layerFlagged++;
      }

      const dirPhrase =
        direction === 'out' ? 'received money' : direction === 'in' ? 'sent money' : 'transacted';
      const flagPhrase = layerFlagged > 0 ? ` (${layerFlagged} flagged)` : '';
      const line =
        nextFrontier.length === 0
          ? `Hop ${h}: no additional accounts matched the active filters.`
          : `Hop ${h}: ${nextFrontier.length} account${nextFrontier.length === 1 ? '' : 's'}${flagPhrase} ${dirPhrase} across ${layerTransfers.toLocaleString('en-US')} transfer${layerTransfers === 1 ? '' : 's'} totaling ${fmtAmt(layerAmount, opts.currency)}.`;

      layers.push({
        hop: h,
        accounts: nextFrontier.length,
        transfers: layerTransfers,
        totalAmount: Number(layerAmount.toFixed(2)),
        flaggedAccounts: layerFlagged,
        summary: line,
      });
      summary.push(line);
      frontier = nextFrontier;
    }

    const accountIds = Array.from(visited);
    const devRun = this.runRead(
      'Shared Devices in Hop View',
      `UNWIND $ids AS aid
MATCH (a:Account {id: aid})-[:USED_DEVICE]->(d:Device)
WITH d, collect(DISTINCT a.id) AS accts
WHERE size(accts) >= 2
RETURN d.id AS id, size(accts) AS acct_count
ORDER BY acct_count DESC
LIMIT 15`,
      { ids: accountIds },
    );
    const deviceIds = devRun.rows.map((r) => String(r.id));

    const locRun = this.runRead(
      'Shared Locations in Hop View',
      `UNWIND $ids AS aid
MATCH (a:Account {id: aid})-[:AT_LOCATION]->(l:Location)
WITH l, collect(DISTINCT a.id) AS accts
WHERE size(accts) >= 2
RETURN l.id AS id, size(accts) AS acct_count
ORDER BY acct_count DESC
LIMIT 10`,
      { ids: accountIds },
    );
    const locationIds = locRun.rows.map((r) => String(r.id));

    if (deviceIds.length > 0) {
      summary.push(
        `Shared devices: ${deviceIds.length} device${deviceIds.length === 1 ? '' : 's'} link multiple accounts in this view.`,
      );
    }
    if (locationIds.length > 0) {
      summary.push(
        `Shared locations: ${locationIds.length} location${locationIds.length === 1 ? '' : 's'} link multiple accounts in this view.`,
      );
    }

    return {
      seedId,
      hops,
      direction,
      nodeIds: [...accountIds, ...deviceIds, ...locationIds],
      hopByNodeId,
      deviceIds,
      locationIds,
      layers,
      summary,
      elapsedMs: Number((performance.now() - t0).toFixed(1)),
      run: lastRun,
    };
  }

  /** Write the walk as an auditable (:Judgment)-[:DECIDED]->(seed). Re-stamping replaces the old one. */
  stampWalkJudgment(walk: WalkResult): QueryRun {
    const run = this.run(
      'Stamp Walk (:Judgment)',
      `MATCH (a${this.L} {id: $seed}) WHERE NOT a:Judgment
OPTIONAL MATCH (old:Judgment {id: 'WALK-' + $seed})
DETACH DELETE old
WITH DISTINCT a
CREATE (j:Judgment {id: 'WALK-' + a.id, actor: 'graph-walking-cursor', status: 'WALK_RECORDED', hops: $hops,
  note: $summary, cites: $path, created_at: $now})-[:DECIDED]->(a)
RETURN j.id AS judgment_id, j.actor AS actor, j.status AS status, j.hops AS hops, a.id AS seed_id`,
      { seed: walk.seedId, hops: walk.steps.length, summary: walk.summary, path: [walk.seedId, ...walk.steps.flatMap((s) => (s.chosen ? [s.chosen.toId] : []))], now: new Date().toISOString() },
    );
    if (run.error) throw new Error(run.error);
    return run;
  }
}

type HopQuery = (label: string, cypher: string, params: Record<string, unknown>) => Array<Record<string, unknown>>;

/** Candidate plus the internal cash-out flag; stripped before it leaves the engine. */
type Sink = WalkCandidate & { sink?: string };

const stripSink = ({ sink: _sink, ...c }: Sink): WalkCandidate => c;

/** Plain-English walk summary built only from the step data, so every claim maps to a queried edge. */
function summarizeWalk(w: WalkResult): string {
  const walked = w.steps.filter((s) => s.chosen);
  const last = w.steps[w.steps.length - 1];
  const stop = last?.stopReason ?? 'NO_FORWARD_EDGES';
  const inspected = w.steps.reduce((n, s) => n + s.alternatives.length, 0);
  const skipped = w.steps.reduce((n, s) => n + s.alternatives.filter((a) => a.skippedReason?.startsWith('Supernode')).length, 0);
  if (walked.length === 0) {
    return `Walk from ${w.seedId} (${w.mode} rules) found no onward hop: stopped with ${stop} because ${STOP_TEXT[stop] ?? stop}.${
      skipped ? ` ${skipped} branch${skipped === 1 ? ' was' : 'es were'} skipped as supernode or benign.` : ''
    }`;
  }
  const legs = walked.map((s) => {
    const c = s.chosen!;
    const facts: string[] = [];
    if (c.amount !== undefined && c.edgeType === 'SENT') facts.push(fmtAmt(c.amount));
    if (c.dwellSec !== undefined && c.edgeType === 'SENT') facts.push(`${fmtDwell(c.dwellSec)} dwell`);
    if (c.retentionPct !== undefined && c.retentionPct <= 105 && c.edgeType === 'SENT') facts.push(`${c.retentionPct}% retained`);
    if (c.via) facts.push(`via ${c.via}`);
    if (c.edgeType !== 'SENT' && !c.via) facts.push(`[:${c.edgeType}]`);
    return `${c.toId}${facts.length ? ` (${facts.join(', ')})` : ''}`;
  });
  const end = walked[walked.length - 1].chosen!.toId;
  const why =
    stop === 'REACHED_CASHOUT_SINK' || stop === 'END_OF_DATA'
      ? walked[walked.length - 1].chosen!.reasons.find((r) => r.startsWith('stop: '))?.slice(6) ?? `${end} is a sink`
      : stop === 'CYCLE_CLOSED'
        ? `the flow returned to ${end}`
        : STOP_TEXT[stop] ?? stop;
  return `Walk from ${w.seedId} took ${walked.length} hop${walked.length === 1 ? '' : 's'} on ${w.mode} rules: ${w.seedId} → ${legs.join(' → ')}. Stopped with ${stop} because ${why}. ${inspected} other branch${inspected === 1 ? ' was' : 'es were'} inspected${skipped ? `, ${skipped} skipped as supernode or benign` : ''}.`;
}

/**
 * Pass-through mules, aggregated per account: from its first inflow, the money it received and sent on inside
 * 60 minutes, with outflow 70-105% of inflow. Fan-in and splits count, so no single edge has to fit the band.
 */
const PASSTHROUGH_MULES = `MATCH (:Account)-[i:SENT]->(m:Account)
WITH m, min(i.ts) AS t0
MATCH (:Account)-[i:SENT]->(m) WHERE i.ts <= t0 + 3600
WITH m, t0, sum(i.amount) AS total_in
MATCH (m)-[o:SENT]->(:Account) WHERE o.ts >= t0 AND o.ts <= t0 + 3600
WITH m, total_in, sum(o.amount) AS total_out
WHERE total_out >= total_in * 0.70 AND total_out <= total_in * 1.05
WITH collect(m.id) AS mules`;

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

export type EvasionMutation = 'smurfed' | 'extraHop' | 'delayed' | 'burnerDevice';

/** Cypher writes that attack the planted MULE-* ring in the Evasion Lab. */
const EVASION_MUTATIONS: Record<EvasionMutation, [label: string, cypher: string]> = {
  // Split $9,400 transfer into 4 sub-threshold $2,350 smurf transfers
  smurfed: [
    'Evasion Mutation: Split Into Smurfs',
    `MATCH (h:Account {id: 'MULE-HUB1'})-[t:SENT {tx_id: 'TX-RING-005'}]->(m:Account {id: 'MULE-L2A'})
     DELETE t
     WITH h, m
     UNWIND [1, 2, 3, 4] AS i
     CREATE (h)-[:SENT {tx_id: 'SMURF-' + toString(i), amount: 2350.0, currency: 'USD', payment_format: 'IMPS', ts: 1662020100 + i * 60, ts_str: '2022/09/01 08:16', is_laundering: true, synthetic: true}]->(m)
     RETURN count(*) AS smurf_txs_created`,
  ],
  // Insert a fresh intermediate mule account between MULE-L2A and MULE-L3
  extraHop: [
    'Evasion Mutation: Add Extra Mule Hop',
    `MATCH (a:Account {id: 'MULE-L2A'})-[t:SENT]->(b:Account {id: 'MULE-L3'})
     DELETE t
     CREATE (m:Account {id: 'MULE-GHOST', bank_id: 77, holder_name: 'R. K. Sharma', account_age_days: 6, is_laundering_gt: true, total_in: 9120.0, total_out: 8950.0, synthetic: true})
     CREATE (a)-[:SENT {tx_id: 'GHOST-1', amount: 9120.0, currency: 'USD', payment_format: 'UPI', ts: 1662020580, ts_str: '2022/09/01 08:23', is_laundering: true, synthetic: true}]->(m)
     CREATE (m)-[:SENT {tx_id: 'GHOST-2', amount: 8950.0, currency: 'USD', payment_format: 'IMPS', ts: 1662020820, ts_str: '2022/09/01 08:27', is_laundering: true, synthetic: true}]->(b)
     RETURN m.id AS inserted_mule`,
  ],
  // Mules sit on the hub deposit for 45 min (2700s): shift every downstream ring hop
  delayed: [
    'Evasion Mutation: Add 45-Min Delay',
    `MATCH (a:Account)-[t:SENT]->(:Account)
     WHERE a.id STARTS WITH 'MULE-' AND t.ts >= 1662020500
     SET t.ts = t.ts + 2700, t.evasion_delay = 2700
     RETURN count(t) AS delayed_hops`,
  ],
  // Detach MULE-L2B from DEV-HERDER-01 onto a fresh burner device
  burnerDevice: [
    'Evasion Mutation: Swap to Burner Device',
    `MATCH (a:Account {id: 'MULE-L2B'})-[r:USED_DEVICE]->(:Device {id: 'DEV-HERDER-01'})
     DELETE r
     CREATE (d:Device {id: 'DEV-BURNER-99', os: 'Android 14', model: 'Burner X', synthetic: true})
     CREATE (a)-[:USED_DEVICE {synthetic: true}]->(d)
     RETURN d.id AS burner_device`,
  ],
};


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
    note: 'Chain of 3 pass-through mules: each sends on 70–105% of what it received within 60 min.',
    cypher: `${PASSTHROUGH_MULES}
MATCH (m1:Account)-[t1:SENT]->(m2:Account)-[t2:SENT]->(m3:Account)
WHERE m1.id ${RING} AND m1.id IN mules AND m2.id IN mules AND m3.id IN mules
  AND m1.id <> m3.id AND t2.ts >= t1.ts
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
/** computeNameCandidates compares every pair of names: above this many it would freeze the tab. */
export const NAME_CANDIDATE_LIMIT = 5000;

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
