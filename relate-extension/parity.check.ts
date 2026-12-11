// Parity: `relate run redstring walk` (Python port) must match runGraphWalk in web/src/relateEngine.ts.
// Needs the extension installed: relate extension install redstring --from relate-extension/redstring
// Run from web/: npx esbuild ../relate-extension/parity.check.ts --bundle --platform=node --format=esm \
//   --outfile=/tmp/rs-parity.mjs --log-level=warning && node /tmp/rs-parity.mjs
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initSync } from '../web/node_modules/@relate/relate-wasm/relate.js';
import { RedStringEngine } from '../web/src/relateEngine';

initSync({ module: readFileSync('node_modules/@relate/relate-wasm/relate_bg.wasm') });
const engine = new RedStringEngine();
const relate = process.env.RELATE_BIN ?? `${process.env.HOME}/.local/bin/relate`;
const tmp = mkdtempSync(join(tmpdir(), 'rs-parity-'));
let compared = 0;

for (const f of ['mule', 'icij', 'paysim']) {
  const json = `public/data/${f}_case.json`;
  const b = JSON.parse(readFileSync(json, 'utf8'));
  await engine.initFresh();
  if (f === 'icij') engine.loadIcijBundle(b);
  else engine.loadMuleBundle(b);
  // As the app does after every load: walk lookups then go through the id indexes.
  engine.ensureIndexes();
  const rl = join(tmp, `${f}.rl`);
  execFileSync('python3', ['../scripts/case_to_rl.py', json, rl]);

  const ids: string[] = f === 'icij' ? b.nodes.map((n: { id: string }) => n.id) : b.transactions.map((t: { from_id: string }) => t.from_id);
  const seeds = [...new Set([...(f === 'mule' ? ['MULE-V01', 'CYCLE-A', 'MULE-L2A'] : []), ...ids])].slice(0, 25);
  for (const seed of seeds) {
    const w = engine.runGraphWalk(seed, 5);
    const out = execFileSync(relate, ['run', 'redstring', 'walk', '--seed', seed, '--json', '-d', rl], { encoding: 'utf8' });
    const p = JSON.parse(out);
    const path = [w.seedId, ...w.steps.flatMap((s) => (s.chosen ? [s.chosen.toId] : []))];
    assert.deepEqual(p.path, path, `${f} ${seed}: path`);
    assert.equal(p.summary, w.summary, `${f} ${seed}: summary`);
    assert.deepEqual(
      p.steps.map((s: { chosen: { score: number; reasons: string[] } | null; stopReason: string | null }) => [s.chosen?.score, s.chosen?.reasons, s.stopReason]),
      w.steps.map((s) => [s.chosen?.score, s.chosen?.reasons, s.stopReason]),
      `${f} ${seed}: scores, reasons, stops`,
    );
    compared++;
  }
  console.log(`ok ${f}: ${seeds.length} seeds walk identically in the browser engine and relate run redstring walk`);
}
console.log(`parity.check: all ${compared} walks identical`);
