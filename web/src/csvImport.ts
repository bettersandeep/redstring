import type { TxRow } from './relateEngine';

export const OPTIONAL_COLUMNS = [
  'holder_from',
  'holder_to',
  'currency',
  'payment_format',
  'illicit_from',
  'illicit_to',
  'status',
  'kind_from',
  'kind_to',
  'device_from',
  'device_to',
  'location_from',
  'location_to',
  'ip_prefix',
] as const;
const OPTIONAL = OPTIONAL_COLUMNS;
/** The modal reads only this much of the file: header and preview rows. */
const HEAD_BYTES = 64 * 1024;

function isGzipBlob(file: Blob): boolean {
  const name = 'name' in file && typeof (file as File).name === 'string' ? (file as File).name.toLowerCase() : '';
  return name.endsWith('.gz');
}

function textStreamFor(file: Blob): ReadableStream<string> {
  const raw = file.stream();
  const byteStream = isGzipBlob(file) && typeof DecompressionStream !== 'undefined'
    ? raw.pipeThrough(new DecompressionStream('gzip'))
    : raw;
  return byteStream.pipeThrough(new TextDecoderStream());
}

/**
 * RFC 4180 records: quoted fields, "" escapes, embedded commas/newlines, CRLF or LF.
 * Text comes in chunks of any size: a quote pair or a CRLF can be split between two chunks.
 */
export class CsvRecordParser {
  private field = '';
  private record: string[] = [];
  private quoted = false;
  private afterQuote = false;
  private afterCr = false;
  private started = false;

  push(text: string): string[][] {
    const out: string[][] = [];
    if (!this.started && text !== '') {
      this.started = true;
      text = text.replace(/^\uFEFF/, '');
    }
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (this.afterQuote) {
        this.afterQuote = false;
        if (ch === '"') {
          this.field += '"';
          continue;
        }
        this.quoted = false;
      }
      if (this.quoted) {
        if (ch === '"') this.afterQuote = true;
        else this.field += ch;
        continue;
      }
      const lf = this.afterCr && ch === '\n';
      this.afterCr = false;
      if (lf) continue;
      if (ch === '"' && this.field === '') this.quoted = true;
      else if (ch === ',') {
        this.record.push(this.field);
        this.field = '';
      } else if (ch === '\n' || ch === '\r') {
        this.afterCr = ch === '\r';
        this.endRecord(out);
      } else this.field += ch;
    }
    return out;
  }

  end(): string[][] {
    const out: string[][] = [];
    if (this.field !== '' || this.record.length > 0) this.endRecord(out);
    return out;
  }

  private endRecord(out: string[][]): void {
    this.record.push(this.field);
    if (this.record.some((f) => f.trim() !== '')) out.push(this.record);
    this.record = [];
    this.field = '';
  }
}

/** Epoch seconds, epoch milliseconds, or any Date.parse-able string -> epoch seconds. */
export function parseTimestamp(raw: string): number | null {
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const n = Number(raw);
    return Math.floor(n > 1e12 ? n / 1000 : n);
  }
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000);
}
const parseTs = parseTimestamp;

export interface CsvPreview {
  header: string[];
  preview: string[][];
  /** Data rows; null when the file is larger than the part the modal reads (counted at load). */
  rowCount: number | null;
  bytes: number;
}

/** Column indexes; -1 = not mapped (amount defaults to 1, timestamp to row order). */
export interface ColumnMapping {
  source: number;
  target: number;
  amount: number;
  ts: number;
}

/** Header and the first 3 rows, from the first HEAD_BYTES of the file: the file can be larger than a string can hold. */
export async function readCsvHead(file: Blob): Promise<CsvPreview> {
  if (isGzipBlob(file)) {
    const parser = new CsvRecordParser();
    const records: string[][] = [];
    const reader = textStreamFor(file).getReader();
    let seenBytes = 0;
    while (records.length < 4 && seenBytes < HEAD_BYTES) {
      const chunk = await reader.read();
      if (chunk.done) break;
      seenBytes += chunk.value.length;
      records.push(...parser.push(chunk.value));
    }
    await reader.cancel();
    const header = (records[0] ?? []).map((h) => h.trim());
    return { header, preview: records.slice(1, 4), rowCount: null, bytes: file.size };
  }
  const whole = file.size <= HEAD_BYTES;
  const parser = new CsvRecordParser();
  const records = parser.push(await file.slice(0, HEAD_BYTES).text());
  // A cut file ends in the middle of a record: only the whole file has a complete last record.
  if (whole) records.push(...parser.end());
  const header = (records[0] ?? []).map((h) => h.trim());
  return { header, preview: records.slice(1, 4), rowCount: whole ? Math.max(0, records.length - 1) : null, bytes: file.size };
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

/** Where the problem is when a mapping cannot be used; null when it can. */
export function mappingError(m: ColumnMapping): string | null {
  if (m.source < 0 || m.target < 0) return 'Pick a Source and a Target column.';
  if (m.source === m.target) return 'Source and Target must be different columns.';
  return null;
}

/**
 * Stream a transaction CSV of any size and hand its rows to `onBatch` in batches.
 * Bad rows are skipped and reported, never fatal unless nothing is usable.
 */
export async function streamTransactionCsv(
  file: Blob,
  m: ColumnMapping,
  onBatch: (rows: TxRow[]) => void,
  batchSize = 5000,
): Promise<{ rows: number; skipped: number; errors: string[] }> {
  const bad = mappingError(m);
  if (bad) throw new Error(bad);
  const parser = new CsvRecordParser();
  const errors: string[] = [];
  let extras: Array<readonly [(typeof OPTIONAL)[number], number]> | null = null;
  let batch: TxRow[] = [];
  let index = 0;
  let rows = 0;
  let skipped = 0;
  const reject = (msg: string) => {
    skipped++;
    if (errors.length < 3) errors.push(msg);
  };
  const take = (records: string[][]) => {
    for (const rec of records) {
      if (extras === null) {
        const lower = rec.map((h) => h.trim().toLowerCase());
        extras = OPTIONAL.map((name) => [name, lower.indexOf(name)] as const).filter(([, i]) => i >= 0);
        continue;
      }
      index++;
      const get = (idx: number) => (rec[idx] ?? '').trim();
      const from_id = get(m.source);
      const to_id = get(m.target);
      const amount = m.amount < 0 ? 1 : Math.abs(Number(get(m.amount).replace(/[^0-9.eE-]/g, '')));
      const ts = m.ts < 0 ? index : parseTs(get(m.ts));
      const line = index + 1;
      if (!from_id || !to_id) reject(`Line ${line}: empty source or target.`);
      else if (from_id === to_id) reject(`Line ${line}: source equals target.`);
      else if (!Number.isFinite(amount) || amount === 0) reject(`Line ${line}: amount "${get(m.amount)}" is not a number.`);
      else if (ts === null) reject(`Line ${line}: timestamp "${get(m.ts)}" is not a date or epoch.`);
      else {
        const row: TxRow = { from_id, to_id, amount, ts };
        for (const [name, idx] of extras) if (get(idx)) row[name] = get(idx);
        batch.push(row);
        rows++;
        if (batch.length === batchSize) {
          onBatch(batch);
          batch = [];
        }
      }
    }
  };
  const reader = textStreamFor(file).getReader();
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) take(parser.push(chunk.value));
  take(parser.end());
  if (batch.length > 0) onBatch(batch);
  if (rows === 0) throw new Error(errors.length > 0 ? errors.join(' ') : 'No data rows found.');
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
