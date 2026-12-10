// Run: npx esbuild src/caseBundle.check.ts --bundle --platform=node --format=esm --outfile=/tmp/rs-check.mjs && node /tmp/rs-check.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
const files = ['../data/cases/blind_case.json', ...['mule', 'paysim', 'icij', 'agent_roundtrip'].map((f) => `public/data/${f}_case.json`), 'public/data/bridge_atlas.json'];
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
const merged = engine.merge(cand);
assert.equal(engine.shortestPath('12175695', '12175731').ids.length, 2);
assert.deepEqual(engine.workspaceState().merges.find((m) => m.aId === '12175695')?.unlock, merged.unlock, 'a restored merge keeps its measured reach');

// Bridge Atlas guided demo: QUANTOCK LIMITED, Panama Papers vs Pandora Papers, no path until one [:SAME_AS].
await engine.initFresh();
const atlas = read('public/data/bridge_atlas.json');
engine.importBundle('icij', atlas.data);
const bridge = (atlas.data.meta?.bridges as Array<{ a: string; b: string; a_name: string; b_name: string; reason: string; bundle_reach_before: { a: number; b: number }; bundle_reach_after: { a: number; b: number } }>).find(
  (b) => b.a === '10076801' && b.b === '240024102',
)!;
assert.ok(bridge, 'QUANTOCK bridge is in the atlas');
assert.equal(engine.shortestPath(bridge.a, bridge.b).ids.length, 0, 'no path before the merge');
const q = engine.merge({ id: 'q', aId: bridge.a, aName: bridge.a_name, bId: bridge.b, bName: bridge.b_name, reason: bridge.reason, merged: false });
assert.equal(engine.shortestPath(bridge.a, bridge.b).ids.length, 2, '1 hop after the merge');
assert.deepEqual(
  [q.unlock.reachABefore, q.unlock.reachAAfter, q.unlock.reachBBefore, q.unlock.reachBAfter],
  [bridge.bundle_reach_before.a, bridge.bundle_reach_after.a, bridge.bundle_reach_before.b, bridge.bundle_reach_after.b],
  'the Merger measures the same bundle reach the atlas recorded',
);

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

// The real agent session case (docs/mcp-session.md): analyst and Claude judgments, every cited id exists.
await engine.initFresh();
const session = read('public/data/agent_roundtrip_case.json');
engine.importBundle(session.kind, session.data);
const actors = new Set(engine.judgments().map((j) => j.actor));
assert.ok(actors.has('analyst') && actors.has('agent:claude'), 'analyst and agent:claude judgments both load');
for (const j of session.data.judgments) {
  for (const id of j.cites ?? []) {
    const n = engine.run('cited', 'MATCH (n {id: $id}) RETURN count(n) AS n', { id }).rows[0].n;
    assert.ok(Number(n) > 0, `${j.id}: cited ${id} exists`);
  }
}
assert.equal(engine.run('sa', "MATCH (:Account {id: 'MULE-HUB1'})-[:SAME_AS]-(:Account {id: 'MULE-L2B'}) RETURN count(*) AS n").rows[0].n, 1, 'SAME_AS merge loads');
console.log('caseBundle.check: all passed');
