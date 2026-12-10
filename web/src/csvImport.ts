import type { TxRow } from './relateEngine';

export const MAX_CSV_ROWS = 20000;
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

export interface CsvPreview {
  header: string[];
  preview: string[][];
  rowCount: number;
  records: string[][];
}

/** Column indexes; -1 = not mapped (amount defaults to 1, timestamp to row order). */
export interface ColumnMapping {
  source: number;
  target: number;
  amount: number;
  ts: number;
}

export function readCsv(text: string): CsvPreview {
  const records = parseRecords(text.replace(/^\uFEFF/, ''));
  const header = (records[0] ?? []).map((h) => h.trim());
  return { header, preview: records.slice(1, 4), rowCount: Math.max(0, records.length - 1), records };
}

// Strongest pattern first; the first unused header that matches wins.
const GUESSES: Record<keyof ColumnMapping, RegExp[]> = {
  source: [
    /^(from|src|source|sender|orig|origin|payer|debtor)[ _]?(id|account|acct|acc|no|number)?$/i,
    /^name_?orig$/i,
    /(from|src|sender|orig|payer|debit)/i,
  ],
  target: [
    /^(to|dst|dest|destination|target|receiver|recipient|beneficiary|payee|creditor)[ _]?(id|account|acct|acc|no|number)?$/i,
    /^name_?dest$/i,
    /(to_|dst|dest|receiv|recipient|beneficiar|payee|credit)/i,
  ],
  amount: [/^(amount|amt|value|sum)$/i, /(amount|amt|value)/i],
  ts: [/^(ts|timestamp|time|date|datetime|step)$/i, /(timestamp|time|date)/i],
};

export function guessMapping(header: string[]): ColumnMapping {
  const used = new Set<number>();
  const pick = (field: keyof ColumnMapping): number => {
    for (const re of GUESSES[field]) {
      const i = header.findIndex((h, idx) => !used.has(idx) && re.test(h));
      if (i >= 0) {
        used.add(i);
        return i;
      }
    }
    return -1;
  };
  // Order matters: ids before amount so "from_amount"-style headers never steal the id slot.
  const source = pick('source');
  const target = pick('target');
  return { source, target, amount: pick('amount'), ts: pick('ts') };
}

/** Map any CSV to TxRows. Bad rows are skipped and reported, never fatal unless nothing is usable. */
export function mapTransactionCsv(
  csv: CsvPreview,
  m: ColumnMapping,
): { rows: TxRow[]; skipped: number; errors: string[] } {
  if (m.source < 0 || m.target < 0) return { rows: [], skipped: 0, errors: ['Pick a Source and a Target column.'] };
  if (m.source === m.target) return { rows: [], skipped: 0, errors: ['Source and Target must be different columns.'] };
  if (csv.rowCount > MAX_CSV_ROWS) {
    return { rows: [], skipped: 0, errors: [`Too many rows (${csv.rowCount}). Limit is ${MAX_CSV_ROWS} for in-browser analysis.`] };
  }
  const lower = csv.header.map((h) => h.toLowerCase());
  const extras = OPTIONAL.map((name) => [name, lower.indexOf(name)] as const).filter(([, i]) => i >= 0);
  const rows: TxRow[] = [];
  const errors: string[] = [];
  let skipped = 0;
  const reject = (msg: string) => {
    skipped++;
    if (errors.length < 3) errors.push(msg);
  };
  for (let i = 1; i < csv.records.length; i++) {
    const rec = csv.records[i];
    const get = (idx: number) => (rec[idx] ?? '').trim();
    const from_id = get(m.source);
    const to_id = get(m.target);
    const amount = m.amount < 0 ? 1 : Math.abs(Number(get(m.amount).replace(/[^0-9.eE-]/g, '')));
    const ts = m.ts < 0 ? i : parseTs(get(m.ts));
    const line = i + 1;
    if (!from_id || !to_id) reject(`Line ${line}: empty source or target.`);
    else if (from_id === to_id) reject(`Line ${line}: source equals target.`);
    else if (!Number.isFinite(amount) || amount === 0) reject(`Line ${line}: amount "${get(m.amount)}" is not a number.`);
    else if (ts === null) reject(`Line ${line}: timestamp "${get(m.ts)}" is not a date or epoch.`);
    else {
      const row: TxRow = { from_id, to_id, amount, ts };
      for (const [name, idx] of extras) if (get(idx)) row[name] = get(idx);
      rows.push(row);
    }
  }
  if (rows.length === 0 && errors.length === 0) errors.push('No data rows found.');
  return { rows, skipped, errors };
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
