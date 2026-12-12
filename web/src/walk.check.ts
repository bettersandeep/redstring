// Run: npx esbuild src/walk.check.ts --bundle --platform=node --format=esm --outfile=/tmp/rs-walk.mjs && node /tmp/rs-walk.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync } from '@relate/relate-wasm';
import { guessMapping, readCsvHead } from './csvImport';
import { RedStringEngine, type EvasionMutation, type WalkResult } from './relateEngine';

initSync({ module: readFileSync('node_modules/@relate/relate-wasm/relate_bg.wasm') });
const engine = new RedStringEngine();
const load = async (f: string) => {
  const b = JSON.parse(readFileSync(`public/data/${f}_case.json`, 'utf8'));
  await engine.initFresh();
  if (f === 'icij') engine.loadIcijBundle(b);
  else engine.loadMuleBundle(b);
  return b;
};
const path = (w: WalkResult) => [w.seedId, ...w.steps.flatMap((s) => (s.chosen ? [s.chosen.toId] : []))];
const show = (w: WalkResult) => console.log(`${w.mode} ${path(w).join(' -> ')} [${w.steps.at(-1)?.stopReason}]\n  ${w.summary}`);

await load('mule');
const ring = engine.runGraphWalk('MULE-V01', 5);
show(ring);
assert.equal(ring.mode, 'transaction');
assert.deepEqual(path(ring), ['MULE-V01', 'MULE-HUB1', 'MULE-L2A', 'MULE-L3', 'MULE-CASH']);
assert.equal(ring.steps.at(-1)?.stopReason, 'REACHED_CASHOUT_SINK');
assert.ok(ring.steps[2].chosen!.reasons.some((r) => r.startsWith('+30 fast dwell 8m')), 'L2A -> L3 is a fast, retained relay');
assert.ok(ring.steps[1].alternatives.some((a) => a.toId === 'MULE-L2B'), 'split branch kept as alternative');

const cycle = engine.runGraphWalk('CYCLE-A', 5);
show(cycle);
assert.deepEqual(path(cycle), ['CYCLE-A', 'CYCLE-B', 'CYCLE-C', 'CYCLE-D', 'CYCLE-A']);
assert.equal(cycle.steps.at(-1)?.stopReason, 'CYCLE_CLOSED');

// Whitelisting the next hop must stop the cursor in front of it.
engine.setAccountFeedback('MULE-L3', 'WHITELISTED_BENIGN');
const guarded = engine.runGraphWalk('MULE-L2A', 5);
show(guarded);
assert.ok(!path(guarded).includes('MULE-L3'), 'never walks through a whitelisted account');

const stamp = engine.stampWalkJudgment(ring);
assert.equal(stamp.rows[0].judgment_id, 'WALK-MULE-V01');
assert.deepEqual(
  engine.run('c', `MATCH (j:Judgment {id: 'WALK-MULE-V01'}) RETURN j.cites AS c`).rows[0].c,
  path(ring),
  'the stamp cites the whole walked path, the cash-out included',
);
engine.stampWalkJudgment(ring);
assert.equal(engine.run('n', `MATCH (j:Judgment {id: 'WALK-MULE-V01'})-[:DECIDED]->(a {id: 'MULE-V01'}) RETURN count(j) AS n`).rows[0].n, 1, 're-stamp replaces');

// Evasion Lab: the clean ring trips every graph check; each attack can only flip flat rules.
const status = (tight = false) => Object.fromEntries(engine.evaluateEvasion(tight).map((r) => [r.id, `${r.kind}:${r.status}`]));
const graphOk = (s: Record<string, string>) => Object.values(s).filter((v) => v.startsWith('graph')).every((v) => v !== 'graph:missed');
const attacks: EvasionMutation[] = ['smurfed', 'extraHop', 'delayed', 'burnerDevice'];
await load('mule');
const clean = status();
console.log('evasion clean', clean);
assert.ok(Object.values(clean).every((v) => v.endsWith('caught') || v === 'graph:na'), 'clean ring: every check catches');
for (const a of attacks) {
  await load('mule');
  engine.applyEvasionMutation(a);
  const s = status();
  console.log(`evasion ${a}`, s);
  assert.ok(graphOk(s), `${a}: graph checks still catch`);
}
await load('mule');
attacks.forEach((a) => engine.applyEvasionMutation(a));
const all4 = status();
console.log('evasion all 4', all4);
assert.ok(graphOk(all4), 'all 4 attacks: graph checks still catch');
assert.equal(all4.flat_amount, 'flat:missed');
assert.equal(all4.flat_velocity, 'flat:missed');
assert.ok(Object.values(status(true)).every((v) => v.endsWith('caught') || v === 'graph:na'), 'tightened rules recover');

// The 60-second demo: after the smurf split and the 45-min delay, the walk from the hub still reaches the cash-out.
await load('mule');
engine.applyEvasionMutation('smurfed');
engine.applyEvasionMutation('delayed');
const demo = engine.runGraphWalk('MULE-HUB1', 5);
show(demo);
assert.equal(path(demo).at(-1), 'MULE-CASH');
assert.equal(demo.steps.at(-1)?.stopReason, 'REACHED_CASHOUT_SINK');

const ps0 = await load('paysim');
const pw = engine.runGraphWalk(String(ps0.transactions[0].from_id), 5);
show(pw);
assert.equal(pw.mode, 'transaction');
assert.ok(pw.steps.length > 0 && pw.steps.at(-1)!.stopReason);

// PaySim's one real TRANSFER -> CASH_OUT fraud chain walks 2 hops on real linked rows.
await load('paysim');
const ps = engine.runGraphWalk('C1175896731', 5);
show(ps);
assert.deepEqual(path(ps), ['C1175896731', 'C1714931087', 'C1339132632']);
assert.equal(ps.steps.at(-1)?.stopReason, 'REACHED_CASHOUT_SINK');

// A case without timestamps: the walk follows the flow, but no time rule may score.
await engine.initFresh();
engine.loadMuleBundle({
  accounts: ['N1', 'N2', 'N3'].map((id) => ({ id, holder_name: id })),
  transactions: [
    { tx_id: 'U1', from_id: 'N1', to_id: 'N2', amount: 100 },
    { tx_id: 'U2', from_id: 'N2', to_id: 'N3', amount: 95 },
  ],
});
const untimed = engine.runGraphWalk('N1', 5);
show(untimed);
assert.deepEqual(path(untimed), ['N1', 'N2', 'N3']);
assert.equal(untimed.steps.at(-1)?.stopReason, 'END_OF_DATA');
const utReasons = untimed.steps.flatMap((s) => [s.chosen, ...s.alternatives].flatMap((c) => c?.reasons ?? []));
assert.ok(!utReasons.some((r) => /forward-in-time|dwell/.test(r)), 'no time rules without timestamps');

const icij = await load('icij');
const officer = (icij.nodes as Array<{ id: string; label: string }>).find((n) => n.label === 'Officer')!;
const own = engine.runGraphWalk(officer.id, 5);
show(own);
assert.equal(own.mode, 'ownership');
assert.ok(own.steps.at(-1)!.stopReason);
// Payments: skip a failed transfer, and prefer money that moves on over an earlier payment to a merchant that never pays out.
const payments = new Blob([
  'from_id,to_id,amount,ts,status\n' +
    'S,SHOP,30,2026-12-01T08:00:00Z,Success\n' +
    'S,X,1000,2026-12-01T08:05:00Z,Failed\n' +
    'X,X2,990,2026-12-01T08:06:00Z,Success\n' +
    'S,Y,900,2026-12-01T08:10:00Z,Success\n' +
    'Y,Z,850,2026-12-01T08:20:00Z,Success\n' +
    'Q,S,950,2026-12-01T07:55:00Z,Success\n',
]);
await engine.initFresh();
await engine.loadTransactionCsv(payments, guessMapping((await readCsvHead(payments)).header));
engine.ensureIndexes();
const pay = engine.runGraphWalk('S', 5);
show(pay);
assert.deepEqual(path(pay), ['S', 'Y', 'Z']);
assert.ok(pay.steps[0].chosen!.reasons.includes('+25 money moves on within 24h'));
assert.ok(pay.steps[0].alternatives.some((a) => a.toId === 'X' && a.skippedReason === 'Failed transfer: no money moved'), 'failed transfer skipped');
assert.ok(pay.steps[0].alternatives.some((a) => a.toId === 'SHOP' && !a.skippedReason), 'merchant kept as a lower branch');
assert.equal(pay.steps.at(-1)?.stopReason, 'END_OF_DATA');
console.log('walk.check: all passed');
