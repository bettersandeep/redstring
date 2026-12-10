// Run: npx esbuild src/caseBundle.check.ts --bundle --platform=node --format=esm --outfile=/tmp/rs-check.mjs && node /tmp/rs-check.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { initSync } from '@relate/relate-wasm';
import { labelsCsv, parseCaseBundle } from './caseBundle';
import { RedStringEngine, computeNameCandidates, fulltextQuery } from './relateEngine';

assert.throws(() => parseCaseBundle('{'), /not valid JSON/);
assert.throws(() => parseCaseBundle('{"foo":1}'), /Expected/);
assert.throws(() => parseCaseBundle('{"accounts":[],"transactions":[]}'), /0 accounts/);
assert.throws(() => parseCaseBundle('{"accounts":[{"id":"A"}],"transactions":[{"from_id":"A"}]}'), /from_id/);
assert.equal(parseCaseBundle('{"nodes":[{"id":"N"}],"relationships":[]}').kind, 'icij');
assert.equal(parseCaseBundle('{"nodes":[{"id":"N"}],"edges":[]}').kind, 'icij', '"edges" is an alias of "relationships"');
assert.throws(() => parseCaseBundle('{"nodes":[{"id":"N"}],"relationships":[],"judgments":[{"id":"J"}]}'), /target_id/);
assert.throws(
  () => parseCaseBundle('{"nodes":[{"id":"N"}],"relationships":[],"judgments":[{"id":"J","actor":"a","status":"s","target_id":"N","cites":[1]}]}'),
  /cites/,
);
assert.equal(
  labelsCsv({ B: 'WHITELISTED_BENIGN', 'A,1': 'CONFIRMED_MULE' }, 'T'),
  'account_id,status,actor,exported_at\n"A,1",CONFIRMED_MULE,analyst-feedback,T\nB,WHITELISTED_BENIGN,analyst-feedback,T\n',
);
assert.equal(fulltextQuery('Bigland ent'), 'bigland* bigland~ ent*');
assert.equal(fulltextQuery('bigland~'), 'bigland~', 'Lucene syntax passes through');

initSync({ module: readFileSync('node_modules/@relate/relate-wasm/relate_bg.wasm') });
const engine = new RedStringEngine();
const read = (f: string) => parseCaseBundle(readFileSync(f, 'utf8'));
const files = ['../data/cases/blind_case.json', ...['mule', 'paysim', 'icij', 'sample_agent', 'agent_roundtrip'].map((f) => `public/data/${f}_case.json`)].filter(
  (f) => existsSync(f) || !f.includes('agent_roundtrip'), // the real agent session file lands after phase 3 merges
);
for (const f of files) {
  const b = read(f);
  await engine.initFresh();
  const s = engine.importBundle(b.kind, b.data);
  const count = engine.run('count', `MATCH ()-[r]->() WHERE type(r) <> 'DECIDED' RETURN count(r) AS n`).rows[0].n;
  assert.equal(count, s.edges, `${f}: every edge loaded`);
  console.log(`ok ${f} (${b.kind}) ${s.nodes} nodes, ${s.edges} edges, ${b.data.judgments.length} judgments, ${s.loadMs} ms`);
}

// Full-text search: fuzzy, ranked, over names and ids.
await engine.initFresh();
const icij = read('public/data/icij_case.json');
engine.importBundle('icij', icij.data);
assert.equal(engine.ensureSearchIndex().error, null);
const big = engine.searchNodes('bigland');
assert.ok(engine.lastRun!.label.startsWith('Full-Text Search'), 'search used the full-text index');
assert.ok(['12175695', '12175731'].every((id) => big.some((h) => h.id === id)), 'both BIGLAND spellings found');
assert.ok(big.every((h) => typeof h.score === 'number'), 'ranked');
assert.ok(engine.searchNodes('bigalnd~').some((h) => h.id === '12175731'), 'fuzzy match across a typo');
assert.equal(engine.searchNodes('12175731')[0]?.id, '12175731', 'exact id ranks first');

// The ICIJ merge demo: no path before, 1 hop after.
assert.equal(engine.shortestPath('12175695', '12175731').ids.length, 0);
const cand = computeNameCandidates(icij.data.nodes.map((n) => ({ id: String(n.id), name: String(n.name ?? '') }))).find(
  (c) => c.aId === '12175695' && c.bId === '12175731',
)!;
assert.ok(cand, 'the Merger offers the BIGLAND pair');
engine.merge(cand);
assert.equal(engine.shortestPath('12175695', '12175731').ids.length, 2);

// Judgments round trip: analyst + agent work survives Export Case -> Open Case.
await engine.initFresh();
const mule = read('public/data/mule_case.json');
engine.importBundle('mule', mule.data);
engine.ensureSearchIndex();
assert.equal(engine.searchNodes('mule hub')[0]?.id, 'MULE-HUB1');
const twin = computeNameCandidates((mule.data.accounts as Array<{ id: string; holder_name: string }>).map((a) => ({ id: a.id, name: a.holder_name })), false)[0];
engine.merge(twin);
engine.stampWalkJudgment(engine.runGraphWalk('MULE-V01', 5));
engine.setAccountFeedback('MULE-L3', 'CONFIRMED_MULE');
engine.setFreeze('MULE-HUB1');
engine.loadJudgments([
  { id: 'AG-1', actor: 'agent:test', status: 'SUSPICIOUS', note: 'n', cites: ['MULE-V01', 'MULE-HUB1'], target_id: 'MULE-HUB1', created_at: 'T' },
  // Pipeline stores add their own keys; they are kept, nested values as JSON text.
  ...parseCaseBundle(
    JSON.stringify({ nodes: [{ id: 'X' }], relationships: [], judgments: [{ id: 'P-1', actor: 'daily-scan', status: 'FLAGGED', target_id: 'MULE-L2A', run_at: 'R', detectors: { hub: 1 } }] }),
  ).data.judgments,
]);
const before = engine.judgments();
const exported = JSON.parse(JSON.stringify(engine.exportCase('mule', { title: 'rt' })));
assert.ok((exported.infra_links as string[][]).some((l) => l[1] === 'SAME_AS'), 'merge exported');
const back = parseCaseBundle(JSON.stringify(exported));
await engine.initFresh();
engine.importBundle(back.kind, back.data);
const after = engine.judgments();
assert.deepEqual(after.map((j) => j.id).sort(), before.map((j) => j.id).sort(), 'every judgment survives');
assert.deepEqual(after.find((j) => j.id === 'AG-1'), before.find((j) => j.id === 'AG-1'));
assert.equal(after[0].actor, 'agent:test', 'agent judgments list first');
assert.deepEqual([after.find((j) => j.id === 'P-1')?.run_at, after.find((j) => j.id === 'P-1')?.detectors], ['R', '{"hub":1}'], 'extra keys kept');
assert.equal(engine.run('m', `MATCH (:Account {id: $a})-[:SAME_AS]->(:Account {id: $b}) RETURN count(*) AS n`, { a: twin.aId, b: twin.bId }).rows[0].n, 1);
const ws = engine.workspaceState();
assert.equal(ws.frozen, 'MULE-HUB1');
assert.deepEqual(ws.feedback, [['MULE-L3', 'CONFIRMED_MULE']]);
assert.deepEqual(engine.freezeBlast('MULE-HUB1').blast.cutOffIds.sort(), ['MULE-CASH', 'MULE-L2A', 'MULE-L2B', 'MULE-L3']);

// The sample agent case cites real, connected paths.
await engine.initFresh();
const sample = read('public/data/sample_agent_case.json');
engine.importBundle(sample.kind, sample.data);
for (const j of sample.data.judgments) {
  assert.ok(j.actor.startsWith('agent:'), `${j.id} is an agent judgment`);
  const cites = j.cites ?? [];
  for (let i = 1; i < cites.length; i++) {
    const n = engine.run('hop', 'MATCH (a {id: $a})--(b {id: $b}) RETURN count(*) AS n', { a: cites[i - 1], b: cites[i] }).rows[0].n;
    assert.ok(Number(n) > 0, `${j.id}: ${cites[i - 1]} - ${cites[i]} is a real link`);
  }
}
assert.equal(engine.judgments().filter((j) => j.actor.startsWith('agent:')).length, 2);
console.log('caseBundle.check: all passed');
