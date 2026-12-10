// Run: npx esbuild src/caseBundle.check.ts --bundle --platform=node --format=esm --outfile=/tmp/rs-check.mjs && node /tmp/rs-check.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync } from '@relate/relate-wasm';
import { labelsCsv, parseCaseBundle } from './caseBundle';
import { RedStringEngine } from './relateEngine';

assert.throws(() => parseCaseBundle('{'), /not valid JSON/);
assert.throws(() => parseCaseBundle('{"foo":1}'), /Expected/);
assert.throws(() => parseCaseBundle('{"accounts":[],"transactions":[]}'), /0 accounts/);
assert.throws(() => parseCaseBundle('{"accounts":[{"id":"A"}],"transactions":[{"from_id":"A"}]}'), /from_id/);
assert.equal(parseCaseBundle('{"nodes":[{"id":"N"}],"relationships":[]}').kind, 'icij');
assert.equal(
  labelsCsv({ B: 'WHITELISTED_BENIGN', 'A,1': 'CONFIRMED_MULE' }, 'T'),
  'account_id,status,actor,exported_at\n"A,1",CONFIRMED_MULE,analyst-feedback,T\nB,WHITELISTED_BENIGN,analyst-feedback,T\n',
);

initSync({ module: readFileSync('node_modules/@relate/relate-wasm/relate_bg.wasm') });
const engine = new RedStringEngine();
const files = ['../data/cases/blind_case.json', ...['mule', 'paysim', 'elliptic', 'icij'].map((f) => `public/data/${f}_case.json`)];
for (const f of files) {
  const b = parseCaseBundle(readFileSync(f, 'utf8'));
  await engine.initFresh();
  const s = b.kind === 'mule' ? engine.loadMuleBundle(b.data) : engine.loadIcijBundle(b.data);
  const count = engine.run('count', 'MATCH ()-[r]->() RETURN count(r) AS n').rows[0].n;
  assert.equal(count, s.edges, `${f}: every edge loaded`);
  console.log(`ok ${f} (${b.kind}) ${s.nodes} nodes, ${s.edges} edges, ${s.loadMs} ms`);
}
console.log('caseBundle.check: all passed');
