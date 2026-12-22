import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync } from '@relate/relate-wasm';
import { explainWalkStep, parseQuickNlQuestion, runQuickNlQuery } from './nlGraph';
import { formatAmount, RedStringEngine, type WalkStep } from './relateEngine';
import { guessMapping } from './csvImport';
import { isGzipCsvFile, isParquetFile } from './parquetImport';

initSync({ module: readFileSync('node_modules/@relate/relate-wasm/relate_bg.wasm') });

// 0. Currency formatting tests (never hardcode USD)
assert.equal(formatAmount(187700, 'INR'), '₹1,87,700');
assert.equal(formatAmount(9400, 'USD'), '$9,400');
assert.equal(formatAmount(5000, 'EUR'), '€5,000');
assert.equal(formatAmount(5000, ''), '5,000');

// 1. Plain-English NL parser tests
assert.deepEqual(parseQuickNlQuestion('show 2 hops out of MULE-HUB1', null), {
  kind: 'hop',
  seedId: 'MULE-HUB1',
  hops: 2,
  direction: 'out',
});
assert.deepEqual(parseQuickNlQuestion('3 hops in', 'ACCT-9'), {
  kind: 'hop',
  seedId: 'ACCT-9',
  hops: 3,
  direction: 'in',
});
assert.deepEqual(parseQuickNlQuestion('follow the money from MBR-725564', null), {
  kind: 'walk',
  seedId: 'MBR-725564',
});
assert.deepEqual(parseQuickNlQuestion('find shared devices', null), { kind: 'shared_device' });
assert.deepEqual(parseQuickNlQuestion('show shared locations', null), { kind: 'shared_location' });
assert.deepEqual(parseQuickNlQuestion('transfers over 50k', null), { kind: 'high_amount', minAmount: 50000 });
assert.deepEqual(parseQuickNlQuestion('accounts linked to fraud', null), {
  kind: 'exposure',
  minFlagged: 2,
  minTransfers: 3,
});
assert.equal(parseQuickNlQuestion('hello world', null), null);

// 2. Follow-the-Money plain-English step explanation
const sampleStep: WalkStep = {
  hop: 1,
  fromId: 'MULE-HUB1',
  chosen: {
    toId: 'MULE-L2A',
    toLabel: 'R. Sharma',
    edgeType: 'SENT',
    amount: 9400,
    dwellSec: 240,
    retentionPct: 96,
    score: 80,
    reasons: ['fast relay'],
  },
  alternatives: [
    { toId: 'MULE-L2B', toLabel: 'S. Sharma', edgeType: 'SENT', score: 40, reasons: [] },
  ],
};
const stepText = explainWalkStep(sampleStep, 'USD');
assert.ok(stepText.includes('MULE-HUB1 -> MULE-L2A'), stepText);
assert.ok(stepText.includes('$9,400'), stepText);
assert.ok(explainWalkStep(sampleStep, 'INR').includes('₹9,400'));
assert.ok(explainWalkStep(sampleStep, '').includes('9,400'));
assert.ok(stepText.includes('4 min'), stepText);
assert.ok(stepText.includes('96%'), stepText);
assert.ok(stepText.includes('Picked over 1 other branch'), stepText);

// 3. File type helpers
assert.equal(isParquetFile(new File([''], 'txns.parquet')), true);
assert.equal(isParquetFile(new File([''], 'txns.csv')), false);
assert.equal(isGzipCsvFile(new File([''], 'txns.csv.gz')), true);

// 4. End-to-end RelateDB WASM: enriched CSV (Device + Location) + 1/2/3-hop explorer + NL-to-Graph
const csvText = [
  'from_id,to_id,amount,ts,status,illicit_from,device_from,device_to,location_from,location_to',
  'SEED-1,HOP1-A,10000,1700000000,Success,true,DEV-RING,DEV-RING,MUMBAI,MUMBAI',
  'SEED-1,HOP1-B,200,1700000060,Failed,true,DEV-RING,DEV-OTHER,MUMBAI,DELHI',
  'HOP1-A,HOP2-A,9500,1700000300,Success,false,DEV-RING,DEV-2,MUMBAI,MUMBAI',
  'HOP2-A,HOP3-CASH,9200,1700000600,Success,false,DEV-2,DEV-3,MUMBAI,PUNE',
].join('\n');

const engine = new RedStringEngine();
await engine.initFresh();
const blob = new File([csvText], 'enriched.csv', { type: 'text/csv' });
const mapping = guessMapping(csvText.split('\n')[0].split(','));
const loaded = await engine.loadTransactionCsv(blob, mapping);

assert.equal(loaded.skipped, 0);
// 5 accounts + 4 devices + 3 locations = 12 nodes
assert.equal(loaded.nodes, 12, `expected 12 nodes, got ${loaded.nodes}`);

// 1-hop completed only
const h1 = engine.exploreHops('SEED-1', { hops: 1, direction: 'out', onlyCompleted: true });
assert.deepEqual(h1.layers.map((l) => l.accounts), [1]);
assert.ok(h1.nodeIds.includes('HOP1-A'));
assert.ok(!h1.nodeIds.includes('HOP1-B'), 'failed transfer should be excluded when onlyCompleted=true');
assert.ok(h1.deviceIds.includes('DEV-RING'), 'shared device DEV-RING should be discovered');
assert.ok(h1.locationIds.includes('MUMBAI'), 'shared location MUMBAI should be discovered');

// 3-hop outgoing
const h3 = engine.exploreHops('SEED-1', { hops: 3, direction: 'out', onlyCompleted: true });
assert.deepEqual(h3.layers.map((l) => l.accounts), [1, 1, 1]);
assert.ok(h3.nodeIds.includes('HOP3-CASH'));
assert.ok(h3.summary.some((s) => s.startsWith('Hop 3:')));

// NL query runner on shared devices
const nlDev = await runQuickNlQuery(
  {
    run: async (l, c, p) => engine.run(l, c, p),
    runRead: async (l, c, p) => engine.runRead(l, c, p),
    exploreHops: async (sid, opts) => engine.exploreHops(sid, opts),
  },
  { kind: 'shared_device' },
);
assert.ok(nlDev.nodeIds.includes('DEV-RING'), nlDev.summary);

console.log('frmPoc.check.ts: ALL PASSED');
