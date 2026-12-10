// Run: npx esbuild src/walk.check.ts --bundle --platform=node --format=esm --outfile=/tmp/rs-walk.mjs && node /tmp/rs-walk.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync } from '@relate/relate-wasm';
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

for (const f of ['paysim', 'elliptic']) {
  const b = await load(f);
  const w = engine.runGraphWalk(String(b.transactions[0].from_id), 5);
  show(w);
  assert.equal(w.mode, 'transaction');
  assert.ok(w.steps.length > 0 && w.steps.at(-1)!.stopReason);
}

// PaySim's one real TRANSFER -> CASH_OUT fraud chain walks 2 hops on real linked rows.
await load('paysim');
const ps = engine.runGraphWalk('C1175896731', 5);
show(ps);
assert.deepEqual(path(ps), ['C1175896731', 'C1714931087', 'C1339132632']);
assert.equal(ps.steps.at(-1)?.stopReason, 'REACHED_CASHOUT_SINK');

// A slice boundary is not a cash-out, and Elliptic's placeholder amount is never cited.
await load('elliptic');
const el = engine.runGraphWalk('17796937', 5);
show(el);
assert.equal(el.steps.at(-1)?.stopReason, 'END_OF_DATA');
assert.ok(!el.summary.includes('$'), 'no fake BTC amounts');
// Elliptic has no timestamps: no time rule may score, and no name may leak the class.
const elReasons = el.steps.flatMap((s) => [s.chosen, ...s.alternatives].flatMap((c) => c?.reasons ?? []));
assert.ok(!elReasons.some((r) => /forward-in-time|dwell/.test(r)), 'no time rules on Elliptic');
assert.ok(!engine.computeAutoRiskScores().rows.some((r) => r.reasons.includes('Fast relay <60m')), 'no fast relay on Elliptic');
assert.equal(engine.run('n', `MATCH (a:Account) WHERE a.holder_name =~ '(?i).*(illicit|licit|unlabel).*' RETURN count(a) AS n`).rows[0].n, 0);

const icij = await load('icij');
const officer = (icij.nodes as Array<{ id: string; label: string }>).find((n) => n.label === 'Officer')!;
const own = engine.runGraphWalk(officer.id, 5);
show(own);
assert.equal(own.mode, 'ownership');
assert.ok(own.steps.at(-1)!.stopReason);
console.log('walk.check: all passed');
