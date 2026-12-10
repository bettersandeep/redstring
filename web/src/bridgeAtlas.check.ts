// Run: npx esbuild src/bridgeAtlas.check.ts --bundle --platform=node --format=esm --outfile=/tmp/rs-atlas.mjs && node /tmp/rs-atlas.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync } from '@relate/relate-wasm';
import { parseCaseBundle } from './caseBundle';
import { RedStringEngine } from './relateEngine';

initSync({ module: readFileSync('node_modules/@relate/relate-wasm/relate_bg.wasm') });
const raw = readFileSync('public/data/bridge_atlas.json', 'utf8');
assert.ok(raw.length < 1.5e6, `bundle stays under 1.5 MB (${raw.length} bytes)`);
const b = parseCaseBundle(raw);
assert.equal(b.kind, 'icij');
const atlas = b.data as any;
const bridges: any[] = atlas.meta.bridges;
assert.ok(bridges.length >= 20, 'meta.bridges lists the top bridges');

const engine = new RedStringEngine();
await engine.initFresh();
const s = engine.loadIcijBundle(atlas);
assert.equal(engine.run('n', 'MATCH ()-[r]->() RETURN count(r) AS n').rows[0].n, s.edges, 'every edge loaded');
console.log(`loaded ${s.nodes} nodes, ${s.edges} edges in ${s.loadMs} ms`);

for (const br of bridges) {
  const found = engine.run('pair', 'MATCH (a {id: $a}), (b {id: $b}) RETURN a.name AS an, b.name AS bn', { a: br.a, b: br.b }).rows;
  assert.equal(found.length, 1, `${br.a}|${br.b} both nodes exist once`);
  assert.equal(found[0].an, br.a_name);
  assert.equal(found[0].bn, br.b_name);
  assert.ok(br.reach_after.a > br.reach_before.a && br.reach_after.b > br.reach_before.b, 'full-graph reach grows');
  const c = { id: `${br.a}|${br.b}`, aId: br.a, aName: br.a_name, bId: br.b, bName: br.b_name, reason: br.reason, merged: false };
  const { unlock } = engine.merge(c);
  assert.deepEqual(
    [unlock.reachABefore, unlock.reachAAfter, unlock.reachBBefore, unlock.reachBAfter],
    [br.bundle_reach_before.a, br.bundle_reach_after.a, br.bundle_reach_before.b, br.bundle_reach_after.b],
    `${br.a}|${br.b} Merger reach matches the bundle meta`,
  );
  assert.ok(unlock.reachAAfter > unlock.reachABefore && unlock.reachBAfter > unlock.reachBBefore, 'SAME_AS opens new reach');
  engine.unmerge(c);
  console.log(`ok ${br.a_name} | ${br.b_name}: bundle reach a ${unlock.reachABefore}->${unlock.reachAAfter}, b ${unlock.reachBBefore}->${unlock.reachBAfter}`);
}
console.log(`bridgeAtlas.check: all ${bridges.length} bridges passed`);
