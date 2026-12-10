import type { CaseJudgment, FeedbackStatus } from './relateEngine';

/**
 * A `.json` case bundle from `scripts/extract_case.py`, `scripts/daily_mule_scan.py`, or RedString's own Export Case.
 * Either shape may carry `judgments`: (:Judgment)-[:DECIDED]->(target) from analysts or agents (`actor: 'agent:<name>'`).
 */
export type CaseBundle =
  | { kind: 'mule'; data: { meta?: Record<string, unknown>; accounts: Array<Record<string, unknown>>; transactions: unknown[]; judgments: CaseJudgment[] } }
  | { kind: 'icij'; data: { meta?: Record<string, unknown>; nodes: Array<Record<string, unknown>>; relationships: unknown[]; judgments: CaseJudgment[] } };

const isRecordArray = (v: unknown): v is Array<Record<string, unknown>> =>
  Array.isArray(v) && v.every((x) => typeof x === 'object' && x !== null && !Array.isArray(x));

const str = (v: unknown) => typeof v === 'string' && v !== '';

function parseJudgments(v: unknown): CaseJudgment[] {
  if (v === undefined) return [];
  if (!isRecordArray(v)) throw new Error('"judgments" must be a list of objects.');
  return v.map((j, i) => {
    if (!str(j.id) || !str(j.actor) || !str(j.status) || !str(j.target_id)) {
      throw new Error(`Judgment ${i + 1} needs string "id", "actor", "status" and "target_id".`);
    }
    if (j.cites !== undefined && j.cites !== null && !(Array.isArray(j.cites) && j.cites.every((c) => typeof c === 'string'))) {
      throw new Error(`Judgment ${String(j.id)}: "cites" must be a list of node ids.`);
    }
    return {
      ...j,
      id: String(j.id),
      actor: String(j.actor),
      status: String(j.status),
      note: typeof j.note === 'string' ? j.note : null,
      cites: (j.cites as string[] | undefined | null) ?? [],
      target_id: String(j.target_id),
      created_at: typeof j.created_at === 'string' ? j.created_at : null,
    };
  });
}

/** Validate a case file. Throws a plain-language error when the shape is wrong. */
export function parseCaseBundle(text: string): CaseBundle {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error('This file is not valid JSON.');
  }
  if (typeof raw !== 'object' || raw === null) throw new Error('The case file must be a JSON object.');
  const b = raw as Record<string, unknown>;
  const meta = typeof b.meta === 'object' && b.meta !== null ? (b.meta as Record<string, unknown>) : undefined;
  const hasIds = (rows: Array<Record<string, unknown>>) => rows.every((r) => str(r.id));
  const hasEnds = (rows: Array<Record<string, unknown>>) =>
    rows.every((r) => typeof r.from_id === 'string' && typeof r.to_id === 'string');
  const judgments = parseJudgments(b.judgments);

  if (isRecordArray(b.accounts) && isRecordArray(b.transactions)) {
    if (b.accounts.length === 0) throw new Error('The case file has 0 accounts.');
    if (!hasIds(b.accounts)) throw new Error('Every account needs a string "id".');
    if (!hasEnds(b.transactions)) throw new Error('Every transaction needs "from_id" and "to_id".');
    return { kind: 'mule', data: { ...b, meta, accounts: b.accounts, transactions: b.transactions, judgments } };
  }
  // `edges` is accepted as another name for `relationships`.
  const rels = b.relationships ?? b.edges;
  if (isRecordArray(b.nodes) && isRecordArray(rels)) {
    if (b.nodes.length === 0) throw new Error('The case file has 0 nodes.');
    if (!hasIds(b.nodes)) throw new Error('Every node needs a string "id".');
    if (!hasEnds(rels)) throw new Error('Every relationship needs "from_id" and "to_id".');
    return { kind: 'icij', data: { meta, nodes: b.nodes, relationships: rels, judgments } };
  }
  throw new Error('Expected { accounts, transactions } or { nodes, relationships }.');
}

/** Analyst decisions as `account_id,status,actor,exported_at`, ready for a SQL / DuckDB join. */
export function labelsCsv(feedback: Record<string, FeedbackStatus>, exportedAt: string): string {
  const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const rows = Object.entries(feedback)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, status]) => [id, status, 'analyst-feedback', exportedAt].map(cell).join(','));
  return ['account_id,status,actor,exported_at', ...rows].join('\n') + '\n';
}
