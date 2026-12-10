// Run: npx esbuild src/semantic.check.ts --bundle --platform=node --format=esm --external:@huggingface/transformers --outfile=/tmp/rs-sem.mjs && node /tmp/rs-sem.mjs
// Proves the vector index, the full-text index and HYBRID_CYPHER work in RelateDB WASM on the real bundles.
// It skips the transformer model: semantic.fixture.json holds real query vectors from the same model
// and the top-5 ids the relate CLI returned for them (python3 scripts/semantic_query.py --fixture).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync } from '@relate/relate-wasm';
import { RedStringEngine } from './relateEngine';
import { ensureSemanticIndex, hybridSearch, luceneQuery, VEC_INDEX, type SemanticBundle } from './semantic';
import fixture from './semantic.fixture.json';

initSync({ module: readFileSync('node_modules/@relate/relate-wasm/relate_bg.wasm') });
const engine = new RedStringEngine();

assert.equal(luceneQuery('Nominee directors in the BVI!'), 'nominee OR directors OR bvi');
assert.equal(luceneQuery('the'), 'the', 'all stop words: keep them rather than send nothing');
assert.equal(luceneQuery('J.A. Pinösch'), 'j OR pinösch');
assert.equal(luceneQuery('"*:~'), '');

const cos = (a: number[], b: number[]) => {
  let d = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) (d += a[i] * b[i]), (na += a[i] * a[i]), (nb += b[i] * b[i]);
  return d / Math.sqrt(na * nb);
};
const decode = (b64: string) => [...Buffer.from(b64, 'base64')].map((x) => ((x << 24) >> 24) / 127);

for (const f of ['icij', 'mule'] as const) {
  const bundle = JSON.parse(readFileSync(`public/data/${f}_case.json`, 'utf8')) as SemanticBundle & Record<string, unknown>;
  await engine.initFresh();
  if (f === 'icij') engine.loadIcijBundle(bundle);
  else engine.loadMuleBundle(bundle);
  const items = bundle.semantic!.items;
  assert.equal(await ensureSemanticIndex(engine, bundle), items.length);
  assert.equal(await ensureSemanticIndex(engine, bundle), items.length, 'second call is a no-op');

  for (const fx of fixture.filter((x) => x.case === f)) {
    // 1. The vector index agrees with brute-force cosine over the bundle embeddings.
    const viaIndex = engine.run('v', `CALL db.index.vector.queryNodes('${VEC_INDEX}', 10, $q) YIELD node, score RETURN node.id AS id, 2 * score - 1 AS cos`, { q: fx.qvec });
    assert.equal(viaIndex.error, null, viaIndex.error ?? '');
    const brute = items.map((it) => ({ id: it.id, cos: cos(fx.qvec, decode(it.emb)) })).sort((a, b) => b.cos - a.cos);
    viaIndex.rows.forEach((r, i) => assert.ok(Math.abs(Number(r.cos) - brute[i].cos) < 1e-5, `${fx.query}: vector rank ${i + 1}`));

    // 2. The hybrid Cypher in WASM returns what the relate CLI returned for the same vector.
    const { hits, elapsedMs } = await hybridSearch(engine, fx.qvec, fx.query, { limit: 5 });
    console.log(`${f} "${fx.query}" ${elapsedMs} ms -> ${hits.map((h) => `${h.name} [${h.id}]`).join(', ')}`);
    assert.deepEqual(hits.map((h) => h.id), fx.cli_top5, `${fx.query}: WASM == CLI`);
    for (const h of hits) {
      assert.ok(h.vectorRank !== null || h.fulltextRank !== null, 'every result comes from an index');
      assert.ok(Math.abs(h.score - h.fused - h.graphBoost) < 1e-12, 'score = fused + graph');
    }
    assert.ok(hits.some((h) => h.neighbours.length > 0), 'neighbourhoods returned');
  }

  // 3. Signals can be switched off: vector-only never ranks a node the vector index did not return.
  const fx = fixture.find((x) => x.case === f)!;
  const vOnly = (await hybridSearch(engine, fx.qvec, fx.query, { wf: 0, wg: 0 })).hits;
  assert.ok(vOnly.length > 0 && vOnly.every((h) => h.vectorRank !== null && h.graphBoost === 0));
}
// 4. Bridge Atlas (no .rl): its own embedding finds each sampled node first.
const atlas = JSON.parse(readFileSync('public/data/bridge_atlas.json', 'utf8')) as SemanticBundle & { nodes: unknown[] };
await engine.initFresh();
engine.loadIcijBundle(atlas);
assert.equal(await ensureSemanticIndex(engine, atlas), atlas.semantic!.items.length);
for (const it of atlas.semantic!.items.filter((_, i) => i % 97 === 0)) {
  const hit = (await hybridSearch(engine, decode(it.emb), it.text, { limit: 1, wf: 0 })).hits[0];
  assert.ok(hit.id === it.id || hit.twinIds.includes(it.id) || hit.text === it.text, `atlas ${it.id} finds itself`);
}
console.log(`bridge atlas: ${atlas.semantic!.items.length} embeddings indexed, self-retrieval ok`);
console.log('semantic.check: all passed');
