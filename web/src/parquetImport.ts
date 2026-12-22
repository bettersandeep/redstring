import { parquetMetadataAsync, parquetReadObjects } from 'hyparquet';
import { compressors } from 'hyparquet-compressors';
import {
  mappingError,
  OPTIONAL_COLUMNS,
  parseTimestamp,
  readCsvHead,
  streamTransactionCsv,
  type ColumnMapping,
  type CsvPreview,
} from './csvImport';
import type { TxRow } from './relateEngine';

export function isParquetFile(file: Blob): boolean {
  const name = 'name' in file && typeof (file as File).name === 'string' ? (file as File).name.toLowerCase() : '';
  return name.endsWith('.parquet') || name.endsWith('.pq');
}

export function isGzipCsvFile(file: Blob): boolean {
  const name = 'name' in file && typeof (file as File).name === 'string' ? (file as File).name.toLowerCase() : '';
  return name.endsWith('.csv.gz') || name.endsWith('.gz');
}

function toStringCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return value.toString();
  return String(value).trim();
}

function toTimestamp(value: unknown, fallbackIndex: number): number | null {
  if (value instanceof Date) return Math.floor(value.getTime() / 1000);
  if (typeof value === 'bigint') {
    const num = Number(value);
    return Math.floor(num > 1e12 ? num / 1000 : num);
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    return Math.floor(value > 1e12 ? value / 1000 : value);
  }
  const text = toStringCell(value);
  if (!text) return fallbackIndex;
  return parseTimestamp(text);
}

/** Read header, preview rows, and row count from a .parquet, .csv.gz, or .csv file. */
export async function readTransactionFileHead(file: Blob): Promise<CsvPreview> {
  if (!isParquetFile(file)) {
    return readCsvHead(file);
  }
  const buffer = await file.arrayBuffer();
  const metadata = await parquetMetadataAsync(buffer);
  const header = metadata.schema
    .filter((col) => col.num_children === undefined && col.name)
    .map((col) => col.name);
  const sample = await parquetReadObjects({
    file: buffer,
    compressors,
    rowStart: 0,
    rowEnd: 3,
  });
  const preview = sample.map((row) => header.map((col) => toStringCell(row[col])));
  return {
    header,
    preview,
    rowCount: Number(metadata.num_rows),
    bytes: file.size,
  };
}

/** Stream a Parquet transaction file in row chunks into `onBatch`, using the same ColumnMapping as CSV. */
export async function streamTransactionParquet(
  file: Blob,
  mapping: ColumnMapping,
  onBatch: (rows: TxRow[]) => void,
  batchSize = 5000,
): Promise<{ rows: number; skipped: number; errors: string[] }> {
  const bad = mappingError(mapping);
  if (bad) throw new Error(bad);

  const buffer = await file.arrayBuffer();
  const metadata = await parquetMetadataAsync(buffer);
  const header = metadata.schema
    .filter((col) => col.num_children === undefined && col.name)
    .map((col) => col.name);
  const totalRows = Number(metadata.num_rows);

  const srcCol = header[mapping.source];
  const dstCol = header[mapping.target];
  const amtCol = mapping.amount >= 0 ? header[mapping.amount] : null;
  const tsCol = mapping.ts >= 0 ? header[mapping.ts] : null;
  if (!srcCol || !dstCol) throw new Error('Mapped source or target column was not found in Parquet schema.');

  const lowerHeader = new Map<string, string>();
  for (const col of header) lowerHeader.set(col.toLowerCase(), col);

  const extras: Array<readonly [(typeof OPTIONAL_COLUMNS)[number], string]> = [];
  for (const opt of OPTIONAL_COLUMNS) {
    const matched = lowerHeader.get(opt);
    if (matched) extras.push([opt, matched] as const);
  }

  const columnsToRead = Array.from(
    new Set([srcCol, dstCol, ...(amtCol ? [amtCol] : []), ...(tsCol ? [tsCol] : []), ...extras.map(([, c]) => c)]),
  );

  let rows = 0;
  let skipped = 0;
  const errors: string[] = [];
  const reject = (msg: string) => {
    skipped++;
    if (errors.length < 3) errors.push(msg);
  };

  for (let start = 0; start < totalRows; start += batchSize) {
    const end = Math.min(totalRows, start + batchSize);
    const objects = await parquetReadObjects({
      file: buffer,
      compressors,
      columns: columnsToRead,
      rowStart: start,
      rowEnd: end,
    });
    const batch: TxRow[] = [];
    for (let i = 0; i < objects.length; i++) {
      const rec = objects[i];
      const rowNum = start + i + 1;
      const from_id = toStringCell(rec[srcCol]);
      const to_id = toStringCell(rec[dstCol]);
      const rawAmt = amtCol ? rec[amtCol] : 1;
      const amount =
        typeof rawAmt === 'number'
          ? Math.abs(rawAmt)
          : Math.abs(Number(toStringCell(rawAmt).replace(/[^0-9.eE-]/g, '')));
      const ts = tsCol ? toTimestamp(rec[tsCol], rowNum) : rowNum;

      if (!from_id || !to_id) reject(`Row ${rowNum}: empty source or target.`);
      else if (from_id === to_id) reject(`Row ${rowNum}: source equals target.`);
      else if (!Number.isFinite(amount) || amount === 0) reject(`Row ${rowNum}: invalid amount.`);
      else if (ts === null) reject(`Row ${rowNum}: invalid timestamp.`);
      else {
        const tx: TxRow = { from_id, to_id, amount, ts };
        for (const [optKey, colName] of extras) {
          const val = toStringCell(rec[colName]);
          if (val) tx[optKey] = val;
        }
        batch.push(tx);
        rows++;
      }
    }
    if (batch.length > 0) onBatch(batch);
  }

  if (rows === 0) throw new Error(errors.length > 0 ? errors.join(' ') : 'No valid rows found in Parquet file.');
  return { rows, skipped, errors };
}

/** Unified streamer for .parquet, .csv.gz, and .csv transaction files. */
export async function streamTransactionFile(
  file: Blob,
  mapping: ColumnMapping,
  onBatch: (rows: TxRow[]) => void,
  batchSize = 5000,
): Promise<{ rows: number; skipped: number; errors: string[] }> {
  if (isParquetFile(file)) {
    return streamTransactionParquet(file, mapping, onBatch, batchSize);
  }
  return streamTransactionCsv(file, mapping, onBatch, batchSize);
}
