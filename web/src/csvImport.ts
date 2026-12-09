import type { TxRow } from './relateEngine';

export const MAX_CSV_ROWS = 20000;
const REQUIRED = ['from_id', 'to_id', 'amount', 'ts'] as const;
const OPTIONAL = ['holder_from', 'holder_to', 'currency', 'payment_format'] as const;

/** RFC 4180 records: quoted fields, "" escapes, embedded commas/newlines, CRLF or LF. */
function parseRecords(text: string): string[][] {
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === ',') {
      record.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      record.push(field);
      records.push(record);
      record = [];
      field = '';
    } else field += ch;
  }
  if (field !== '' || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  return records.filter((r) => r.some((f) => f.trim() !== ''));
}

/** Epoch seconds, epoch milliseconds, or any Date.parse-able string -> epoch seconds. */
function parseTs(raw: string): number | null {
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const n = Number(raw);
    return Math.floor(n > 1e12 ? n / 1000 : n);
  }
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}

export function parseTransactionCsv(text: string): { rows: TxRow[]; errors: string[] } {
  const records = parseRecords(text.replace(/^﻿/, ''));
  if (records.length === 0) return { rows: [], errors: ['File is empty.'] };

  const header = records[0].map((h) => h.trim().toLowerCase());
  const col = (name: string) => header.indexOf(name);
  const missing = REQUIRED.filter((c) => col(c) < 0);
  if (missing.length > 0) {
    return { rows: [], errors: [`Missing required column(s): ${missing.join(', ')}. Header must include from_id,to_id,amount,ts.`] };
  }
  if (records.length - 1 > MAX_CSV_ROWS) {
    return { rows: [], errors: [`Too many rows (${records.length - 1}). Limit is ${MAX_CSV_ROWS} for in-browser analysis.`] };
  }

  const rows: TxRow[] = [];
  const errors: string[] = [];
  for (let i = 1; i < records.length; i++) {
    const rec = records[i];
    const get = (name: string) => (rec[col(name)] ?? '').trim();
    const from_id = get('from_id');
    const to_id = get('to_id');
    const amount = Number(get('amount').replace(/[$,\s]/g, ''));
    const ts = parseTs(get('ts'));
    const line = i + 1;
    if (!from_id || !to_id) errors.push(`Line ${line}: from_id and to_id are required.`);
    else if (from_id === to_id) errors.push(`Line ${line}: from_id equals to_id.`);
    else if (!Number.isFinite(amount) || amount <= 0) errors.push(`Line ${line}: amount "${get('amount')}" is not a positive number.`);
    else if (ts === null) errors.push(`Line ${line}: ts "${get('ts')}" is not a valid date or epoch.`);
    else {
      const row: TxRow = { from_id, to_id, amount, ts };
      for (const opt of OPTIONAL) {
        if (col(opt) >= 0 && get(opt)) row[opt] = get(opt);
      }
      rows.push(row);
    }
    if (errors.length >= 5) break;
  }
  return { rows, errors };
}

/** Sample: smurfing hub -> 2 layering mules -> collector, a 3-hop pass-through chain, a 4-account wash loop, plus benign noise. */
export function generateSampleCsv(): string {
  const t0 = Date.parse('2026-12-01T08:00:00Z');
  const at = (min: number) => new Date(t0 + min * 60000).toISOString();
  const rows: Array<[string, string, number, number, string, string, string]> = [
    // Smurfing hub: 4 victims fan in, hub fans out >= 75% within 2h
    ['V-101', 'HUB-77', 4800, 0, 'Sunita Rao', 'Rahul Sharma', 'UPI'],
    ['V-102', 'HUB-77', 4950, 3, 'Deepak Nair', 'Rahul Sharma', 'UPI'],
    ['V-103', 'HUB-77', 4700, 7, 'Meena Kulkarni', 'Rahul Sharma', 'IMPS'],
    ['V-104', 'HUB-77', 4600, 11, 'Harish Joshi', 'Rahul Sharma', 'IMPS'],
    ['HUB-77', 'MULE-A', 9400, 15, 'Rahul Sharma', 'R. Sharma', 'IMPS'],
    ['HUB-77', 'MULE-B', 9100, 17, 'Rahul Sharma', 'SHARMA, Rahul', 'IMPS'],
    ['MULE-A', 'COLLECT-9', 9120, 23, 'R. Sharma', 'Vikram Mehta', 'Wire'],
    ['MULE-B', 'COLLECT-9', 8830, 25, 'SHARMA, Rahul', 'Vikram Mehta', 'Wire'],
    ['COLLECT-9', 'OFFRAMP-1', 17400, 32, 'Vikram Mehta', 'Apex Digital Offramp', 'Crypto-Ramp'],
    // 3-hop pass-through chain: 70-105% of value moves each hop within 60 min
    ['V-201', 'PT-1', 12000, 60, 'Anita Desai', 'Kunal Bose', 'UPI'],
    ['PT-1', 'PT-2', 11600, 80, 'Kunal Bose', 'Imran Qureshi', 'IMPS'],
    ['PT-2', 'PT-3', 11250, 105, 'Imran Qureshi', 'K. Bose', 'Wire'],
    // Time-ordered 4-account wash loop inside 4h
    ['LOOP-A', 'LOOP-B', 25000, 120, 'Karan Malhotra', 'Neha Verma', 'Wire'],
    ['LOOP-B', 'LOOP-C', 24600, 150, 'Neha Verma', 'Arjun Pillai', 'Wire'],
    ['LOOP-C', 'LOOP-D', 24300, 185, 'Arjun Pillai', 'Farah Khan', 'Wire'],
    ['LOOP-D', 'LOOP-A', 24000, 230, 'Farah Khan', 'K. Malhotra', 'Wire'],
    // Benign noise
    ['EMP-1', 'ACME-PAYROLL', 1500, 300, 'Lata Iyer', 'Acme Payroll', 'ACH'],
    ['ACME-PAYROLL', 'EMP-2', 3200, 420, 'Acme Payroll', 'Rohit Das', 'ACH'],
    ['EMP-2', 'GROCER-5', 86.4, 600, 'Rohit Das', 'Fresh Mart', 'Card'],
    ['EMP-3', 'GROCER-5', 42.1, 900, 'Sara Thomas', 'Fresh Mart', 'Card'],
  ];
  const esc = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return [
    'from_id,to_id,amount,ts,holder_from,holder_to,currency,payment_format',
    ...rows.map(([f, t, amt, min, hf, ht, pf]) => [f, t, amt.toFixed(2), at(min), hf, ht, 'USD', pf].map(esc).join(',')),
  ].join('\n');
}
