// Tool execution for the live agent, kept free of the SDK and the skill text so it runs in a Node check.
import type { QueryRun } from './relateEngine';

const MAX_ROWS = 100;
const MAX_RESULT_CHARS = 12_000;
/** Bulky properties that would flood the context: embeddings and the search blob. */
const HIDDEN_KEYS = new Set(['emb', 'search_text']);

export interface AgentEngine {
  run(label: string, cypher: string, params?: Record<string, unknown>): Promise<QueryRun>;
  runRead(label: string, cypher: string, params?: Record<string, unknown>): Promise<QueryRun>;
}

/** Drop bulky keys at any depth, so `RETURN n` does not ship a 384-float embedding. */
function slim(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(slim);
  if (v && typeof v === 'object') {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([k]) => !HIDDEN_KEYS.has(k)).map(([k, x]) => [k, slim(x)]));
  }
  return v;
}

/** Every string in a query result: the node ids among them are what the board draws. */
export function collectStrings(v: unknown, out: Set<string>) {
  if (typeof v === 'string') out.add(v);
  else if (Array.isArray(v)) v.forEach((x) => collectStrings(x, out));
  else if (v && typeof v === 'object') Object.values(v).forEach((x) => collectStrings(x, out));
}

export interface ToolOutcome {
  content: string;
  isError: boolean;
  /** Ids in the result that are nodes in the case: what the board lights up. */
  ids: string[];
  statement: string;
  rows: number;
  elapsedMs: number;
}

/** Run one tool call against the engine. Never throws: a bad call becomes an error result the model can read. */
export async function runTool(engine: AgentEngine, name: string, input: unknown): Promise<ToolOutcome> {
  const fail = (msg: string, statement = ''): ToolOutcome => ({ content: msg, isError: true, ids: [], statement, rows: 0, elapsedMs: 0 });
  if (name === 'get_schema') {
    const labels = await engine.runRead(
      'Agent: get_schema (labels)',
      'MATCH (n) WITH labels(n)[0] AS label, count(*) AS count, collect(keys(n))[0] AS keys RETURN label, count, keys ORDER BY count DESC',
    );
    const rels = await engine.runRead(
      'Agent: get_schema (relationships)',
      'MATCH (a)-[r]->(b) RETURN type(r) AS type, labels(a)[0] AS from, labels(b)[0] AS to, count(*) AS count ORDER BY count DESC',
    );
    const err = labels.error ?? rels.error;
    if (err) return fail(err, 'get_schema');
    const nodes = labels.rows.map((r) => ({ ...r, keys: ((r.keys as string[]) ?? []).filter((k) => !HIDDEN_KEYS.has(k)) }));
    return {
      content: JSON.stringify({ nodes, relationships: rels.rows }),
      isError: false,
      ids: [],
      statement: 'get_schema',
      rows: nodes.length + rels.rows.length,
      elapsedMs: labels.elapsedMs + rels.elapsedMs,
    };
  }
  if (name !== 'read_cypher' && name !== 'write_cypher') return fail(`Unknown tool: ${name}`);
  const { statement, parameters } = (input ?? {}) as { statement?: unknown; parameters?: unknown };
  if (typeof statement !== 'string' || !statement.trim()) return fail('`statement` must be a non-empty string.');
  if (parameters != null && (typeof parameters !== 'object' || Array.isArray(parameters))) {
    return fail('`parameters` must be an object.', statement);
  }
  // Small local models often write keys as "$id"; Cypher wants "id".
  const params = parameters == null ? undefined : Object.fromEntries(Object.entries(parameters).map(([k, v]) => [k.replace(/^\$/, ''), v]));
  const run =
    name === 'read_cypher' ? await engine.runRead('Agent: read_cypher', statement, params) : await engine.run('Agent: write_cypher', statement, params);
  if (run.error) return fail(run.error, statement);
  const rows = run.rows.slice(0, MAX_ROWS).map(slim);
  let content = JSON.stringify({ rows, row_count: run.rows.length, ...(run.rows.length > MAX_ROWS ? { truncated_to: MAX_ROWS } : {}) });
  if (content.length > MAX_RESULT_CHARS) content = `${content.slice(0, MAX_RESULT_CHARS)} ... [truncated; return fewer columns or add LIMIT]`;
  const found = new Set<string>();
  collectStrings(rows, found);
  const candidates = Array.from(found).slice(0, 300);
  const known = candidates.length
    ? (await engine.runRead('Agent: ids on the board', 'MATCH (n) WHERE n.id IN $ids AND NOT n:Judgment RETURN n.id AS id', { ids: candidates })).rows.map((r) =>
        String(r.id),
      )
    : [];
  return { content, isError: false, ids: known, statement, rows: run.rows.length, elapsedMs: run.elapsedMs };
}

