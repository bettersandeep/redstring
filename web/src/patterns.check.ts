// Run: npm run check. Pass-Through, Hubs and Cycles run per account and split into buckets on large graphs (runBucketed):
// a split run must give the rows of a one-statement run.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync } from '@relate/relate-wasm';
import { RedStringEngine, type PatternMode, type PatternParams } from './relateEngine';

initSync({ module: readFileSync('node_modules/@relate/relate-wasm/relate_bg.wasm') });
const P: PatternParams = { minPassPct: 75, maxDelayMin: 60, minConnections: 5, maxLoopHops: 4, loopWindowMin: 240 };

for (const f of ['mule', 'icij']) {
  const engine = new RedStringEngine();
  await engine.initFresh();
  const bundle = JSON.parse(readFileSync(`public/data/${f}_case.json`, 'utf8'));
  if (f === 'icij') engine.loadIcijBundle(bundle);
  else engine.loadMuleBundle(bundle);
  engine.ensureIndexes();
  const cases: Array<[PatternMode, PatternParams]> = [
    ['passthrough', P],
    ['passthrough', { ...P, minPassPct: 50, maxDelayMin: 240 }],
    ['hubs', { ...P, minConnections: 2 }],
    ['hubs', { ...P, minConnections: 10 }],
    ['cycles', { ...P, maxLoopHops: 2, loopWindowMin: 15 }],
    ['cycles', { ...P, maxLoopHops: 5, loopWindowMin: 240 }],
  ];
  for (const [mode, p] of cases) {
    const one = engine.findPattern(mode, p);
    assert.equal(one.run.error, null);
    assert.ok(!one.run.label.includes('statements'), 'a demo case runs as one statement');
    (engine as unknown as { buckets: Map<string, number> }).buckets.set(mode, 4);
    const split = engine.findPattern(mode, p);
    assert.match(split.run.label, /4 statements/);
    assert.deepEqual(split.rows, one.rows, `${f} ${mode} ${JSON.stringify(p)}`);
    (engine as unknown as { buckets: Map<string, number> }).buckets.delete(mode);
  }
  assert.ok(engine.findPattern('hubs', { ...P, minConnections: 2 }).rows.length > 0, `${f}: hubs finds rows`);
}
console.log('patterns checks passed');
