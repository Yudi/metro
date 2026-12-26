import { createReadStream, createWriteStream } from 'node:fs';
import { once } from 'node:events';
import csv from 'csv-parser';

export type CsvRow = Record<string, string>;

export interface CsvTable {
  readonly headers: string[];
  readonly rows: CsvRow[];
}

export async function readCsv(path: string): Promise<CsvTable> {
  const input = createReadStream(path);
  const parser = input.pipe(csv());
  input.on('error', (error) => parser.destroy(error));
  const headers: string[] = [];
  const rows: CsvRow[] = [];
  parser.on('headers', (values: string[]) => headers.push(...values));
  try {
    for await (const row of parser as AsyncIterable<CsvRow>) rows.push(row);
  } finally {
    parser.destroy();
    input.destroy();
  }
  if (headers.length === 0) throw new Error(`CSV has no header row: ${path}`);
  return { headers, rows };
}

export async function readCsvIfPresent(path: string): Promise<CsvTable | null> {
  try {
    return await readCsv(path);
  } catch (error) {
    if (isMissingFile(error)) return null;
    throw error;
  }
}

export async function forEachCsvRow(
  path: string,
  onHeaders: (headers: readonly string[]) => void | Promise<void>,
  onRow: (row: CsvRow) => void | Promise<void>,
): Promise<void> {
  const input = createReadStream(path);
  const parser = input.pipe(csv());
  input.on('error', (error) => parser.destroy(error));
  let headers: string[] = [];
  let headersHandled = false;
  parser.on('headers', (values: string[]) => {
    headers = values;
  });
  try {
    for await (const row of parser as AsyncIterable<CsvRow>) {
      if (!headersHandled) {
        await onHeaders(headers);
        headersHandled = true;
      }
      await onRow(row);
    }
    if (!headersHandled && headers.length > 0) await onHeaders(headers);
  } finally {
    parser.destroy();
    input.destroy();
  }
  if (headers.length === 0) throw new Error(`CSV has no header row: ${path}`);
}

export async function writeCsv(path: string, headers: readonly string[], rows: readonly CsvRow[]): Promise<void> {
  const output = createWriteStream(path, { encoding: 'utf8' });
  try {
    await writeChunk(output, `${headers.map(escapeCsv).join(',')}\r\n`);
    for (const row of rows) {
      await writeChunk(output, `${headers.map((header) => escapeCsv(row[header] ?? '')).join(',')}\r\n`);
    }
    output.end();
    await once(output, 'finish');
  } catch (error) {
    output.destroy();
    throw error;
  }
}

export async function filterCsv(
  source: string,
  destination: string,
  keep: (row: CsvRow) => boolean,
): Promise<void> {
  const input = createReadStream(source);
  const parser = input.pipe(csv());
  input.on('error', (error) => parser.destroy(error));
  const output = createWriteStream(destination, { encoding: 'utf8' });
  let headers: string[] = [];
  let headerWritten = false;
  parser.on('headers', (values: string[]) => {
    headers = values;
  });
  try {
    for await (const row of parser as AsyncIterable<CsvRow>) {
      if (!headerWritten) {
        await writeChunk(output, `${headers.map(escapeCsv).join(',')}\r\n`);
        headerWritten = true;
      }
      if (keep(row)) {
        await writeChunk(
          output,
          `${headers.map((header) => escapeCsv(row[header] ?? '')).join(',')}\r\n`,
        );
      }
    }
    if (headers.length === 0) throw new Error(`CSV has no header row: ${source}`);
    if (!headerWritten) await writeChunk(output, `${headers.map(escapeCsv).join(',')}\r\n`);
    output.end();
    await once(output, 'finish');
  } catch (error) {
    parser.destroy();
    input.destroy();
    output.destroy();
    throw error;
  } finally {
    parser.destroy();
    input.destroy();
  }
}

export function encodeCsv(headers: readonly string[], rows: readonly CsvRow[]): string {
  return `${headers.map(escapeCsv).join(',')}\r\n${rows
    .map((row) => `${headers.map((header) => escapeCsv(row[header] ?? '')).join(',')}\r\n`)
    .join('')}`;
}

export function escapeCsv(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

async function writeChunk(output: NodeJS.WritableStream, chunk: string): Promise<void> {
  if (!output.write(chunk)) await once(output, 'drain');
}

function isMissingFile(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}
