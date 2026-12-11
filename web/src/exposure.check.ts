// Run: npm run check. Convicted Exposure thresholds, its stamp, the board projection, and Cypher drift across the
// browser engine, the redstring-investigator skill and the Relate extension.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync } from '@relate/relate-wasm';
import { EXPOSURE_CLEAR, EXPOSURE_FIND, EXPOSURE_MATCH, EXPOSURE_STAMP, RedStringEngine, type ExposureParams } from './relateEngine';

initSync({ module: readFileSync('node_modules/@relate/relate-wasm/relate_bg.wasm') });

const rows: string[] = ['from_id,to_id,amount,ts,illicit_from,illicit_to,status,kind_from,kind_to'];
let t = 0;
const tx = (from: string, to: string, status = 'Success') => {
  const conv = (id: string) => String(id.startsWith('C'));
  const kind = (id: string) => (id.startsWith('G') ? 'outside_vpa' : id.startsWith('M') ? 'merchant' : 'member');
  rows.push([from, to, 100, 1790000000 + t++ * 60, conv(from), conv(to), status, kind(from), kind(to)].join(','));
};
tx('C1', 'U1'); tx('C1', 'U1'); tx('C2', 'U1'); // 2 convicted, 3 transfers
tx('C1', 'U2'); tx('C1', 'U2'); tx('C1', 'U2'); // 1 convicted, 3 transfers
tx('C1', 'U3'); tx('C2', 'U3'); tx('C3', 'U3', 'Failed'); // 3 convicted only with the failed one
tx('U4', 'C1'); tx('U4', 'C2'); tx('U4', 'C3'); // sends to convicted
tx('C1', 'M1'); tx('C2', 'M1'); tx('C3', 'M1'); // a merchant
tx('C1', 'G1'); tx('C2', 'G1'); tx('C3', 'G1');
for (let i = 0; i < 250; i++) tx(`X${i}`, 'G1'); // a gateway: 253 counterparties

const engine = new RedStringEngine();
await engine.initFresh();
await engine.loadTransactionCsv(new Blob([rows.join('\n')]), { source: 0, target: 1, amount: 2, ts: 3 });
assert.equal(engine.ensureIndexes().error, null);
assert.deepEqual(engine.accountKinds(), ['member', 'merchant', 'outside_vpa']);

const base: ExposureParams = { minConvicted: 2, minTransfers: 3, direction: 'both', kind: '', maxCounterparties: 200, includeFailed: false };
const ids = (p: Partial<ExposureParams>) => {
  const res = engine.findExposure({ ...base, ...p });
  assert.equal(res.run.error, null);
  return res.rows.map((r) => r.id).sort();
};
assert.deepEqual(ids({}), ['M1', 'U1', 'U4']);
assert.deepEqual(ids({ minConvicted: 1 }), ['M1', 'U1', 'U2', 'U4']);
assert.deepEqual(ids({ includeFailed: true }), ['M1', 'U1', 'U3', 'U4']);
assert.deepEqual(ids({ maxCounterparties: 1000 }), ['G1', 'M1', 'U1', 'U4']);
assert.deepEqual(ids({ direction: 'in' }), ['M1', 'U1']);
assert.deepEqual(ids({ direction: 'out' }), ['U4']);
assert.deepEqual(ids({ kind: 'merchant' }), ['M1']);
// Buckets split the candidates exactly: their union is the one-statement result.
const one = engine.run('one', EXPOSURE_FIND, { ...base, limit: 100, buckets: 1, bucket: 0 }).rows.map((r) => r.id).sort();
const split = [0, 1, 2].flatMap((bucket) => engine.run('split', EXPOSURE_FIND, { ...base, limit: 100, buckets: 3, bucket }).rows.map((r) => r.id)).sort();
assert.deepEqual(split, one);
const u1 = engine.findExposure(base).rows.find((r) => r.id === 'U1')!;
assert.deepEqual([u1.convicted, u1.transfers, u1.amount, u1.counterparties, u1.convictedIds.sort()], [2, 3, 300, 2, ['C1', 'C2']]);

// Stamp writes every match; a stamp at stricter thresholds clears the older ones.
const first = engine.stampExposure(base);
assert.deepEqual([first.cleared, first.stamped], [0, 3]);
const j = engine.judgments('U1')[0];
assert.equal(j.actor, 'rule:convicted-exposure');
assert.equal(j.status, 'SUSPECTED');
assert.deepEqual([...(j.cites ?? [])].sort(), ['C1', 'C2', 'U1']);
assert.match(String(j.note), /^Dealt with 2 convicted accounts in 3 transfers\. Rule: >= 2 convicted/);
const second = engine.stampExposure({ ...base, direction: 'out' });
assert.deepEqual([second.cleared, second.stamped], [3, 1]);
assert.equal(engine.judgments('U1').length, 0);

// The board: links between focus nodes always come back, other links share the context budget.
const board = engine.boardProjection(['G1', 'C1', 'U4'], 6);
assert.equal(board.error, null);
const pairs = new Set(board.rows.map((r) => `${r.s_id}>${r.e_id}`));
assert.ok(pairs.has('C1>G1') && pairs.has('U4>C1'), 'links between focus nodes are always drawn');
assert.ok(board.rows.filter((r) => r.a_id === 'G1').length <= 1 + 2, 'G1 keeps its focus link plus at most 2 others');
assert.ok(board.rows.some((r) => r.a_id === 'U4' && r.a_suspected === true), 'a stamped suspect is marked');
assert.ok(board.rows.some((r) => r.b_id === 'C1' && r.b_gt === true), 'a convicted account is marked');

// One Cypher text in the engine, the skill and the Relate extension.
const skill = readFileSync('../skills/redstring-investigator/SKILL.md', 'utf8');
for (const q of [EXPOSURE_FIND, EXPOSURE_CLEAR, EXPOSURE_STAMP]) assert.ok(skill.includes(q), 'SKILL.md drifted from relateEngine.ts');
const ext = readFileSync('../relate-extension/redstring/redstring.py', 'utf8');
for (const q of [EXPOSURE_MATCH, EXPOSURE_FIND.slice(EXPOSURE_MATCH.length + 1), EXPOSURE_CLEAR, EXPOSURE_STAMP.slice(EXPOSURE_MATCH.length + 1)]) {
  assert.ok(ext.includes(q), 'redstring.py drifted from relateEngine.ts');
}
console.log('exposure checks passed');
