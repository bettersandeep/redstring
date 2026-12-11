// Run: npm run check (esbuild bundles this for node).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initSync } from '@relate/relate-wasm';
import { CsvRecordParser, generateSampleCsv, readCsvHead, streamTransactionCsv, type ColumnMapping } from './csvImport';
import { RedStringEngine, type TxRow } from './relateEngine';

// A quote pair, a CRLF or a BOM can fall on a chunk edge: every split must give the records of a one-pass parse.
const tricky = '﻿from,to,amount,note\r\n"A,1",B,10,"say ""hi"""\r\nC,D,20,"two\nlines"\n\n,,,\nE,F,30,\r';
const whole = (() => {
  const p = new CsvRecordParser();
  return [...p.push(tricky), ...p.end()];
})();
assert.deepEqual(whole, [
  ['from', 'to', 'amount', 'note'],
  ['A,1', 'B', '10', 'say "hi"'],
  ['C', 'D', '20', 'two\nlines'],
  ['E', 'F', '30', ''],
]);
for (let cut = 0; cut <= tricky.length; cut++) {
  const p = new CsvRecordParser();
  assert.deepEqual([...p.push(tricky.slice(0, cut)), ...p.push(tricky.slice(cut)), ...p.end()], whole, `split at ${cut}`);
}

const sample = new Blob([generateSampleCsv()]);
const head = await readCsvHead(sample);
assert.equal(head.rowCount, 20);
assert.equal(head.preview.length, 3);
const mapping: ColumnMapping = { source: 0, target: 1, amount: 2, ts: 3 };
const batches: TxRow[][] = [];
const res = await streamTransactionCsv(sample, mapping, (rows) => batches.push(rows), 7);
assert.deepEqual(batches.map((b) => b.length), [7, 7, 6]);
assert.equal(res.rows, 20);
assert.equal(batches[0][0].holder_from, 'Sunita Rao');
await assert.rejects(streamTransactionCsv(sample, { ...mapping, target: 0 }, () => undefined), /must be different/);

// A file larger than the part the modal reads: the row count waits for the load.
const big = new Blob([generateSampleCsv() + '\n' + 'X,Y,1,2026-12-01T00:00:00Z,,,,\n'.repeat(5000)]);
assert.equal((await readCsvHead(big)).rowCount, null);
const bigRes = await streamTransactionCsv(big, mapping, () => undefined);
assert.equal(bigRes.rows, 5020);
// illicit_from / illicit_to set is_laundering_gt; a later row can label an account an earlier row left plain.
initSync({ module: readFileSync('node_modules/@relate/relate-wasm/relate_bg.wasm') });
const labelled = new Blob([
  'from_id,to_id,amount,ts,illicit_from,illicit_to,status,kind_from,kind_to\n' +
    'A,B,10,2026-12-01T00:00:00Z,true,false,Success,member,merchant\n' +
    'B,C,10,2026-12-01T00:01:00Z,,1,Failed,merchant,member\n' +
    'C,D,10,2026-12-01T00:02:00Z,false,,Success,member,member\n' +
    'D,B,10,2026-12-01T00:03:00Z,no,yes,Success,member,merchant\n',
]);
const engine = new RedStringEngine();
await engine.initFresh();
await engine.loadTransactionCsv(labelled, mapping);
const gt = engine.run('gt', 'MATCH (a:Account) WHERE a.is_laundering_gt = true RETURN a.id AS id ORDER BY id').rows.map((r) => r.id);
assert.deepEqual(gt, ['A', 'B', 'C']);
// Export Case -> Open Case keeps kind, status and the labels, so the CLI and MCP see the same graph as the browser.
const facts = (e: RedStringEngine) =>
  e.run('facts', `MATCH (a:Account)-[t:SENT]->(b:Account)
RETURN a.id + '>' + b.id + ' ' + a.kind + '>' + b.kind + ' ' + t.status + ' ' + coalesce(a.is_laundering_gt, false) AS f ORDER BY f`).rows.map((r) => r.f);
const before = facts(engine);
assert.ok(before.includes('B>C merchant>member Failed true'), before.join('; '));
const exported = engine.exportCase('mule', {});
await engine.initFresh();
engine.importBundle('mule', exported as any);
assert.deepEqual(facts(engine), before);
console.log('csvImport checks passed');
