// Hybrid search: vector index + full-text index + graph context, in ONE Cypher on RelateDB WASM.
// The query model (all-MiniLM-L6-v2, quantized ONNX) is self-hosted under public/models/ and
// loaded only on the first semantic search. scripts/semantic_query.py runs the same HYBRID_CYPHER
// on a .rl store (it reads this file), so an agent on the CLI gets the same ranking.

type Row = Record<string, unknown>;
/** Anything with RedStringEngine.run's shape. */
type RunResult = { rows: Row[]; error: string | null; elapsedMs: number };
/** Anything with RedStringEngine.run's shape: the in-thread engine (sync) or the worker client (async). */
export interface CypherRunner {
  run(label: string, cypher: string, params?: Record<string, unknown>): RunResult | Promise<RunResult>;
}

export interface SemanticBundle {
  semantic?: { model: string; dims: number; items: Array<{ id: string; text: string; emb: string }> };
}

export interface Neighbour {
  id: string;
  label: string;
  name: string;
  rel: string;
}

export interface SemanticHit {
  id: string;
  label: string;
  name: string;
  text: string;
  /** Raw cosine similarity (-1..1); null when the node was not in the vector top-k. */
  vectorScore: number | null;
  vectorRank: number | null;
  /** Full-text (Lucene) score; null when the node was not a full-text hit. */
  fulltextScore: number | null;
  fulltextRank: number | null;
  /** Reciprocal-rank fusion of the vector and full-text ranks. */
  fused: number;
  /** Other result groups within 2 hops of this node. */
  graphSupport: number;
  graphBoost: number;
  score: number;
  /** Nodes with the same description, folded into this result. */
  twinIds: string[];
  twins: number;
  degree: number;
  neighbours: Neighbour[];
}

export interface SemanticOptions {
  /** Results to return (default 10). */
  limit?: number;
  /** Candidates taken from each index (default 100). */
  k?: number;
  /** Neighbours and twin ids listed per result (default 8). */
  fanout?: number;
  /** Signal weights: vector RRF, full-text RRF, graph boost (default 1, 1, 0). On the ICIJ eval
   *  (data/findings/hybrid-search-eval.md) a graph boost of 0.5 ranked linked context above direct
   *  matches, so by default graph links are returned as context and do not change the order. */
  wv?: number;
  wf?: number;
  wg?: number;
}

export const MODEL_ID = 'Xenova/all-MiniLM-L6-v2';
export const VEC_INDEX = 'rs_vec';
export const TEXT_INDEX = 'rs_text';

/**
 * Candidates = vector top-k UNION full-text top-k. Each list is ranked and fused with
 * reciprocal-rank fusion (1 / (61 + rank0)). Nodes with an identical description are folded
 * into one result. Each result then gets its graph context: how many other results sit within
 * 2 hops, a boost of wg x the best fused score among them (wg = 0 by default), and its 1-hop
 * neighbourhood for the board.
 */
export const HYBRID_CYPHER = `CALL db.index.vector.queryNodes('rs_vec', $k, $qvec) YIELD node, score
WITH collect(node) AS vn, collect(2 * score - 1) AS vs
CALL {
  CALL db.index.fulltext.queryNodes('rs_text', $lucene) YIELD node, score
  WITH node, score ORDER BY score DESC LIMIT $k
  RETURN collect(node) AS fn, collect(score) AS fs
}
UNWIND vn + [x IN fn WHERE NOT x IN vn] AS n
WITH n, vs, fs,
     [i IN range(0, size(vn) - 1) WHERE vn[i] = n][0] AS vi,
     [i IN range(0, size(fn) - 1) WHERE fn[i] = n][0] AS fi
WITH n, vs[vi] AS vec, fs[fi] AS ft, vi + 1 AS vrank, fi + 1 AS frank,
     $wv * coalesce(1.0 / (61 + vi), 0.0) + $wf * coalesce(1.0 / (61 + fi), 0.0) AS rrf
WHERE rrf > 0
WITH n, vec, ft, vrank, frank, rrf ORDER BY rrf DESC, n.id
WITH coalesce(n.search_text, n.id) AS text,
     collect({n: n, vec: vec, ft: ft, vrank: vrank, frank: frank, rrf: rrf}) AS same
WITH collect({text: text, h: same[0], twins: [x IN same[1..] | x.n.id]}) AS groups
UNWIND groups AS g
WITH g, groups, g.h.n AS n
CALL {
  WITH n, g, groups
  OPTIONAL MATCH (n)-[*1..2]-(m) WHERE m <> n
  WITH g, groups, collect(DISTINCT coalesce(m.search_text, m.id)) AS near
  RETURN [x IN groups WHERE x.text <> g.text AND x.text IN near | x.h.rrf] AS support
}
CALL {
  WITH n
  OPTIONAL MATCH (n)-[r]-(m)
  RETURN count(m) AS degree,
         collect({id: m.id, label: labels(m)[0], name: coalesce(m.name, m.holder_name, m.id), rel: type(r)})[0..$fanout] AS neighbours
}
WITH g, n, support, degree, neighbours,
     $wg * reduce(b = 0.0, s IN support | CASE WHEN s > b THEN s ELSE b END) AS boost
RETURN n.id AS id, labels(n)[0] AS label, coalesce(n.name, n.holder_name, n.id) AS name, n.search_text AS text,
       g.h.vec AS vector_score, g.h.vrank AS vector_rank, g.h.ft AS fulltext_score, g.h.frank AS fulltext_rank,
       g.h.rrf AS fused, size(support) AS graph_support, boost AS graph_boost, g.h.rrf + boost AS score,
       g.twins[0..$fanout] AS twin_ids, size(g.twins) AS twins, degree, neighbours
ORDER BY score DESC, id
LIMIT $limit`;

/** Lucene's default English stop words. Same list in scripts/semantic_query.py. */
const STOP = new Set(
  'a an and are as at be but by for if in into is it no not of on or such that the their then there these they this to was will with'.split(' '),
);

/** Free text -> OR of plain terms (no Lucene syntax reaches the index). Empty when nothing searchable. */
export function luceneQuery(text: string): string {
  const terms = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const kept = terms.filter((t) => !STOP.has(t));
  return (kept.length ? kept : terms).join(' OR ');
}

function decodeEmb(b64: string): number[] {
  const bin = atob(b64);
  const out = new Array<number>(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = ((bin.charCodeAt(i) << 24) >> 24) / 127;
  return out;
}

/** Writes bundle embeddings into the loaded graph and creates both indexes. Idempotent per database. */
export async function ensureSemanticIndex(engine: CypherRunner, bundle: SemanticBundle): Promise<number> {
  const items = bundle.semantic?.items ?? [];
  if (items.length === 0) throw new Error('This case has no embeddings. Run scripts/embed_case.py for it.');
  const have = await engine.run('Semantic: index check', `MATCH (n) WHERE n.emb IS NOT NULL RETURN count(n) AS n`);
  if (Number(have.rows[0]?.n ?? 0) > 0) return Number(have.rows[0].n);
  const must = async (label: string, cypher: string, params?: Record<string, unknown>) => {
    const r = await engine.run(label, cypher, params);
    if (r.error) throw new Error(r.error);
    return r.rows;
  };
  const labels = new Set<string>();
  for (let i = 0; i < items.length; i += 200) {
    const rows = items.slice(i, i + 200).map((it) => ({ id: it.id, text: it.text, emb: decodeEmb(it.emb) }));
    const got = await must(
      'Semantic: attach embeddings',
      `UNWIND $rows AS r MATCH (n {id: r.id}) SET n.emb = r.emb, n.search_text = r.text RETURN DISTINCT labels(n)[0] AS label`,
      { rows },
    );
    got.forEach((g) => labels.add(String(g.label)));
  }
  const lab = [...labels].sort().join('|');
  await must(
    'Semantic: vector index',
    `CREATE VECTOR INDEX ${VEC_INDEX} IF NOT EXISTS FOR (n:${lab}) ON n.emb OPTIONS {indexConfig: {\`vector.dimensions\`: ${bundle.semantic!.dims}, \`vector.similarity_function\`: 'cosine'}}`,
  );
  await must('Semantic: full-text index', `CREATE FULLTEXT INDEX ${TEXT_INDEX} IF NOT EXISTS FOR (n:${lab}) ON EACH [n.search_text, n.holder_name]`);
  return items.length;
}

/** Runs HYBRID_CYPHER with a precomputed query vector. */
export async function hybridSearch(engine: CypherRunner, qvec: number[], query: string, opts: SemanticOptions = {}) {
  const lucene = luceneQuery(query);
  if (!lucene) throw new Error('Type a search term with letters or digits.');
  const params = {
    qvec,
    lucene,
    k: opts.k ?? 100,
    limit: opts.limit ?? 10,
    fanout: opts.fanout ?? 8,
    wv: opts.wv ?? 1,
    wf: opts.wf ?? 1,
    wg: opts.wg ?? 0,
  };
  const r = await engine.run('Hybrid Search (vector + full-text + graph)', HYBRID_CYPHER, params);
  if (r.error) throw new Error(r.error);
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  const hits: SemanticHit[] = r.rows.map((x) => ({
    id: String(x.id),
    label: String(x.label),
    name: String(x.name),
    text: String(x.text ?? ''),
    vectorScore: num(x.vector_score),
    vectorRank: num(x.vector_rank),
    fulltextScore: num(x.fulltext_score),
    fulltextRank: num(x.fulltext_rank),
    fused: Number(x.fused),
    graphSupport: Number(x.graph_support),
    graphBoost: Number(x.graph_boost),
    score: Number(x.score),
    twinIds: (x.twin_ids as string[]) ?? [],
    twins: Number(x.twins),
    degree: Number(x.degree),
    neighbours: ((x.neighbours as Neighbour[]) ?? []).filter((n) => n.id != null),
  }));
  return { hits, elapsedMs: r.elapsedMs, lucene };
}

type Extractor = (text: string, opts: { pooling: 'mean'; normalize: boolean }) => Promise<{ data: Float32Array }>;
let extractor: Promise<Extractor> | null = null;

/** Loads transformers.js and the model from this origin only. Safe to call many times. */
export function loadModel(onProgress?: (pct: number) => void): Promise<Extractor> {
  extractor ??= (async () => {
    const { env, pipeline, LogLevel } = await import('@huggingface/transformers');
    // Compressed responses carry no content-length, which transformers.js reports as a warning.
    env.logLevel = LogLevel.ERROR;
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    env.localModelPath = 'models/'; // relative to the page (Vite base './'); an absolute URL skips the local tokenizer check
    // Same-origin ONNX runtime files (Vite emits them as assets); never the jsDelivr default.
    env.backends.onnx.wasm!.wasmPaths = {
      wasm: new URL('../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm', import.meta.url).href,
      mjs: new URL('../node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs', import.meta.url).href,
    };
    env.backends.onnx.wasm!.numThreads = 1;
    const pipe = await pipeline('feature-extraction', MODEL_ID, {
      dtype: 'q8',
      device: 'wasm',
      progress_callback: (p: { status: string; progress?: number }) => {
        if (p.status === 'progress' && typeof p.progress === 'number') onProgress?.(p.progress);
      },
    });
    return pipe as unknown as Extractor;
  })();
  extractor.catch(() => (extractor = null));
  return extractor;
}

export async function embedQuery(text: string): Promise<number[]> {
  const out = await (await loadModel())(text, { pooling: 'mean', normalize: true });
  return Array.from(out.data);
}

/** Embed the query in the browser, index the bundle on first use, run the hybrid Cypher. */
export async function semanticSearch(engine: CypherRunner, bundle: SemanticBundle, query: string, opts: SemanticOptions = {}) {
  if (!luceneQuery(query)) throw new Error('Type a search term with letters or digits.');
  const qvec = await embedQuery(query);
  await ensureSemanticIndex(engine, bundle);
  return hybridSearch(engine, qvec, query, opts);
}
