import type { AgentEngine } from './agent';
import { formatAmount, type HopExploreOptions, type HopExploreResult, type QueryRun, type WalkStep } from './relateEngine';

export interface NlGraphResult {
  summary: string;
  details: string[];
  nodeIds: string[];
  flaggedIds: string[];
  cypher: string;
  elapsedMs: number;
  mode: 'hop' | 'exposure' | 'device' | 'location' | 'amount' | 'walk' | 'llm';
  hopResult?: HopExploreResult;
  walkSeedId?: string;
}

export interface NlQueryEngine extends AgentEngine {
  exploreHops(seedId: string, opts: HopExploreOptions): Promise<HopExploreResult>;
}

function fmtMoney(n: number, currency?: string): string {
  return formatAmount(n, currency);
}

function fmtDelay(sec: number): string {
  if (sec < 60) return `${Math.round(sec)} sec`;
  if (sec < 3600) return `${Math.round(sec / 60)} min`;
  return `${(sec / 3600).toFixed(1)} hr`;
}

/** Turn a Follow-the-Money step into plain English for FRM analysts. */
export function explainWalkStep(step: WalkStep, currency?: string): string {
  const chosen = step.chosen;
  if (!chosen) {
    return `Stopped at ${step.fromId}: no eligible outgoing transfer continued the money trail.`;
  }
  const alts = step.alternatives.length;
  const altText =
    alts === 0
      ? 'It was the only eligible next account.'
      : `Picked over ${alts} other branch${alts === 1 ? '' : 'es'}.`;
  const parts: string[] = [];
  if (chosen.amount !== undefined && chosen.edgeType === 'SENT') {
    parts.push(`received ${fmtMoney(chosen.amount, currency)}`);
  }
  if (chosen.dwellSec !== undefined && chosen.edgeType === 'SENT') {
    parts.push(`${fmtDelay(chosen.dwellSec)} after the prior transfer`);
  }
  if (chosen.retentionPct !== undefined && chosen.retentionPct <= 105 && chosen.edgeType === 'SENT') {
    parts.push(`kept ${chosen.retentionPct}% of the incoming amount moving`);
  }
  if (chosen.via) {
    parts.push(`linked through ${chosen.via}`);
  }
  const why = parts.length > 0 ? ` because it ${parts.join(', ')}` : '';
  return `Hop ${step.hop}: ${step.fromId} -> ${chosen.toId}${why}. ${altText}`;
}

export type QuickNlIntent =
  | { kind: 'hop'; seedId: string; hops: 1 | 2 | 3; direction: 'out' | 'in' | 'both' }
  | { kind: 'walk'; seedId: string }
  | { kind: 'exposure'; minFlagged: number; minTransfers: number }
  | { kind: 'shared_device' }
  | { kind: 'shared_location' }
  | { kind: 'high_amount'; minAmount: number }
  | null;

const ACCOUNT_TOKEN_RE = /\b([A-Za-z][A-Za-z0-9_:-]{2,31})\b/g;
const STOP_WORDS = new Set([
  'show', 'find', 'get', 'list', 'trace', 'follow', 'money', 'from', 'for', 'the', 'all', 'with',
  'accounts', 'account', 'hop', 'hops', 'out', 'in', 'into', 'both', 'linked', 'fraud', 'flagged',
  'confirmed', 'mule', 'mules', 'ring', 'rings', 'shared', 'same', 'device', 'devices', 'location',
  'locations', 'transfer', 'transfers', 'above', 'over', 'more', 'than', 'within', 'hours', 'days',
  'who', 'paid', 'sent', 'received', 'connected', 'network', 'graph', 'around', 'near',
]);

function extractAccountId(question: string, selectedNodeId: string | null): string | null {
  const explicit = question.match(/(?:from|of|around|for|account|acct|seed)\s+([A-Za-z0-9_:-]{3,40})/i);
  if (explicit && !STOP_WORDS.has(explicit[1].toLowerCase())) {
    return explicit[1];
  }
  for (const match of question.matchAll(ACCOUNT_TOKEN_RE)) {
    const token = match[1];
    if (/[0-9]/.test(token) && !STOP_WORDS.has(token.toLowerCase())) {
      return token;
    }
  }
  return selectedNodeId;
}

/** Deterministic plain-English parser for common FRM questions (runs offline with zero LLM latency). */
export function parseQuickNlQuestion(question: string, selectedNodeId: string | null): QuickNlIntent {
  const q = question.trim();
  if (!q) return null;
  const lower = q.toLowerCase();

  const hopMatch = lower.match(/\b([123])\s*-?\s*hops?\b/);
  if (hopMatch) {
    const seedId = extractAccountId(q, selectedNodeId);
    if (seedId) {
      const hops = Number(hopMatch[1]) as 1 | 2 | 3;
      const direction: 'out' | 'in' | 'both' =
        /\b(in|incoming|paid|senders|from whom)\b/.test(lower) && !/\b(out|outgoing)\b/.test(lower)
          ? 'in'
          : /\b(out|outgoing|sent to|downstream)\b/.test(lower)
            ? 'out'
            : 'both';
      return { kind: 'hop', seedId, hops, direction };
    }
  }

  if (/\b(follow the money|trace money|auto.?walk|money trail)\b/.test(lower)) {
    const seedId = extractAccountId(q, selectedNodeId);
    if (seedId) return { kind: 'walk', seedId };
  }

  if (/\b(shared|same|common)\s+devices?\b/.test(lower) || /\bdevice\s+(links?|rings?|overlap)\b/.test(lower)) {
    return { kind: 'shared_device' };
  }

  if (/\b(shared|same|common)\s+locations?\b/.test(lower) || /\blocation\s+(links?|rings?|overlap)\b/.test(lower)) {
    return { kind: 'shared_location' };
  }

  const amtMatch = lower.match(/(?:over|above|>=|>|more than)\s*[$₹€£]?\s*([0-9][0-9,]*(?:\.[0-9]+)?)\s*([km])?/);
  if (amtMatch && /\b(transfer|transfers|payment|payments|tx|txn|txns|amount|moved|sent)\b/.test(lower)) {
    const raw = Number(amtMatch[1].replace(/,/g, ''));
    const mult = amtMatch[2] === 'm' ? 1_000_000 : amtMatch[2] === 'k' ? 1_000 : 1;
    if (Number.isFinite(raw) && raw > 0) {
      return { kind: 'high_amount', minAmount: raw * mult };
    }
  }

  if (/\b(linked to fraud|confirmed fraud|convicted|reported|mule ring|flagged accounts)\b/.test(lower)) {
    return { kind: 'exposure', minFlagged: 2, minTransfers: 3 };
  }

  return null;
}

/** Run a deterministic FRM natural-language query and return graph IDs + plain-English summary. */
export async function runQuickNlQuery(
  engine: NlQueryEngine,
  intent: NonNullable<QuickNlIntent>,
  filters?: { minAmount?: number; maxAmount?: number; onlyCompleted?: boolean; hideGateways?: boolean },
): Promise<NlGraphResult> {
  if (intent.kind === 'hop') {
    const res = await engine.exploreHops(intent.seedId, {
      hops: intent.hops,
      direction: intent.direction,
      minAmount: filters?.minAmount,
      maxAmount: filters?.maxAmount,
      onlyCompleted: filters?.onlyCompleted,
      hideGateways: filters?.hideGateways ?? true,
    });
    return {
      summary: `Showing ${intent.hops}-hop ${intent.direction === 'both' ? 'network' : intent.direction === 'out' ? 'outgoing flow' : 'incoming flow'} around ${intent.seedId} (${res.nodeIds.length} nodes).`,
      details: res.summary,
      nodeIds: res.nodeIds,
      flaggedIds: [intent.seedId],
      cypher: res.run.cypher,
      elapsedMs: res.elapsedMs,
      mode: 'hop',
      hopResult: res,
    };
  }

  if (intent.kind === 'walk') {
    return {
      summary: `Following the money out of ${intent.seedId}.`,
      details: [],
      nodeIds: [intent.seedId],
      flaggedIds: [intent.seedId],
      cypher: '',
      elapsedMs: 0,
      mode: 'walk',
      walkSeedId: intent.seedId,
    };
  }

  if (intent.kind === 'shared_device') {
    const cypher = `MATCH (a:Account)-[:USED_DEVICE]->(d:Device)<-[:USED_DEVICE]-(b:Account)
WHERE a.id < b.id
WITH d, collect(DISTINCT a.id) + collect(DISTINCT b.id) AS accts
RETURN d.id AS device_id, accts[0..10] AS accounts, size(accts) AS account_count
ORDER BY account_count DESC
LIMIT 25`;
    const run: QueryRun = await engine.runRead('NL: Shared Devices', cypher);
    const ids = new Set<string>();
    const devices: string[] = [];
    for (const row of run.rows) {
      const devId = String(row.device_id);
      devices.push(devId);
      ids.add(devId);
      const list = Array.isArray(row.accounts) ? row.accounts : [];
      for (const acc of list) ids.add(String(acc));
    }
    return {
      summary:
        devices.length === 0
          ? 'No shared devices found in this dataset.'
          : `Found ${devices.length} shared device${devices.length === 1 ? '' : 's'} linking ${ids.size - devices.length} accounts.`,
      details: run.rows.slice(0, 5).map((r) => `Device ${String(r.device_id)} is shared by ${Number(r.account_count)} accounts.`),
      nodeIds: Array.from(ids),
      flaggedIds: devices,
      cypher,
      elapsedMs: run.elapsedMs,
      mode: 'device',
    };
  }

  if (intent.kind === 'shared_location') {
    const cypher = `MATCH (a:Account)-[:AT_LOCATION]->(l:Location)<-[:AT_LOCATION]-(b:Account)
WHERE a.id < b.id
WITH l, collect(DISTINCT a.id) + collect(DISTINCT b.id) AS accts
RETURN l.id AS location_id, accts[0..10] AS accounts, size(accts) AS account_count
ORDER BY account_count DESC
LIMIT 20`;
    const run: QueryRun = await engine.runRead('NL: Shared Locations', cypher);
    const ids = new Set<string>();
    const locs: string[] = [];
    for (const row of run.rows) {
      const locId = String(row.location_id);
      locs.push(locId);
      ids.add(locId);
      const list = Array.isArray(row.accounts) ? row.accounts : [];
      for (const acc of list) ids.add(String(acc));
    }
    return {
      summary:
        locs.length === 0
          ? 'No shared locations found in this dataset.'
          : `Found ${locs.length} shared location${locs.length === 1 ? '' : 's'} linking ${ids.size - locs.length} accounts.`,
      details: run.rows.slice(0, 5).map((r) => `Location ${String(r.location_id)} links ${Number(r.account_count)} accounts.`),
      nodeIds: Array.from(ids),
      flaggedIds: locs,
      cypher,
      elapsedMs: run.elapsedMs,
      mode: 'location',
    };
  }

  if (intent.kind === 'high_amount') {
    const cypher = `MATCH (a:Account)-[r:SENT]->(b:Account)
WHERE r.amount >= $minAmount
RETURN a.id AS from_id, b.id AS to_id, r.amount AS amount
ORDER BY r.amount DESC
LIMIT 60`;
    const run: QueryRun = await engine.runRead('NL: High-Value Transfers', cypher, { minAmount: intent.minAmount });
    const ids = new Set<string>();
    for (const row of run.rows) {
      ids.add(String(row.from_id));
      ids.add(String(row.to_id));
    }
    return {
      summary:
        run.rows.length === 0
          ? `No transfers found above ${fmtMoney(intent.minAmount)}.`
          : `Showing ${run.rows.length} transfers above ${fmtMoney(intent.minAmount)} across ${ids.size} accounts.`,
      details: run.rows
        .slice(0, 5)
        .map((r) => `${String(r.from_id)} -> ${String(r.to_id)}: ${fmtMoney(Number(r.amount))}`),
      nodeIds: Array.from(ids),
      flaggedIds: [],
      cypher,
      elapsedMs: run.elapsedMs,
      mode: 'amount',
    };
  }

  // exposure
  const cypher = `MATCH (bad:Account)
WHERE coalesce(bad.is_laundering_gt, false) = true
MATCH (bad)-[r:SENT]-(cand:Account)
WHERE NOT coalesce(cand.is_laundering_gt, false)
WITH cand, count(DISTINCT bad) AS flagged_links, count(r) AS transfers, sum(r.amount) AS volume
WHERE flagged_links >= $minFlagged AND transfers >= $minTransfers
RETURN cand.id AS id, flagged_links, transfers, volume
ORDER BY flagged_links DESC, transfers DESC
LIMIT 30`;
  const run: QueryRun = await engine.runRead('NL: Accounts Linked to Confirmed Fraud', cypher, {
    minFlagged: intent.minFlagged,
    minTransfers: intent.minTransfers,
  });
  const ids = run.rows.map((r) => String(r.id));
  return {
    summary:
      ids.length === 0
        ? 'No accounts matched the fraud-link threshold.'
        : `Found ${ids.length} accounts linked to ${intent.minFlagged}+ confirmed fraud accounts.`,
    details: run.rows
      .slice(0, 5)
      .map(
        (r) =>
          `${String(r.id)}: linked to ${Number(r.flagged_links)} flagged accounts across ${Number(r.transfers)} transfers (${fmtMoney(Number(r.volume))}).`,
      ),
    nodeIds: ids,
    flaggedIds: ids.slice(0, 10),
    cypher,
    elapsedMs: run.elapsedMs,
    mode: 'exposure',
  };
}
