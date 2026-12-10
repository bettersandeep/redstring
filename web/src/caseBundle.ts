import type { FeedbackStatus } from './relateEngine';

/** A `.json` case bundle from `scripts/extract_case.py` or `scripts/daily_mule_scan.py`. */
export type CaseBundle =
  | { kind: 'mule'; data: { meta?: Record<string, unknown>; accounts: Array<Record<string, unknown>>; transactions: unknown[] } }
  | { kind: 'icij'; data: { meta?: Record<string, unknown>; nodes: Array<Record<string, unknown>>; relationships: unknown[] } };

const isRecordArray = (v: unknown): v is Array<Record<string, unknown>> =>
  Array.isArray(v) && v.every((x) => typeof x === 'object' && x !== null && !Array.isArray(x));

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
  const hasIds = (rows: Array<Record<string, unknown>>) => rows.every((r) => typeof r.id === 'string' && r.id !== '');
  const hasEnds = (rows: Array<Record<string, unknown>>) =>
    rows.every((r) => typeof r.from_id === 'string' && typeof r.to_id === 'string');

  if (isRecordArray(b.accounts) && isRecordArray(b.transactions)) {
    if (b.accounts.length === 0) throw new Error('The case file has 0 accounts.');
    if (!hasIds(b.accounts)) throw new Error('Every account needs a string "id".');
    if (!hasEnds(b.transactions)) throw new Error('Every transaction needs "from_id" and "to_id".');
    return { kind: 'mule', data: { meta, accounts: b.accounts, transactions: b.transactions } };
  }
  if (isRecordArray(b.nodes) && isRecordArray(b.relationships)) {
    if (b.nodes.length === 0) throw new Error('The case file has 0 nodes.');
    if (!hasIds(b.nodes)) throw new Error('Every node needs a string "id".');
    if (!hasEnds(b.relationships)) throw new Error('Every relationship needs "from_id" and "to_id".');
    return { kind: 'icij', data: { meta, nodes: b.nodes, relationships: b.relationships } };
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
