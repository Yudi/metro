import { join } from 'node:path';
import { readCsvIfPresent, writeCsv, type CsvRow } from './csv';

/** Match the pinned Nigiri importer's minute precision and positive integer headway rounding. */
export function normalizeMotisFrequency(row: CsvRow): CsvRow {
  const minutes = (value: string | undefined): number => {
    const match = value?.match(/^(\d{1,3}):([0-5]\d):([0-5]\d)$/);
    if (!match) throw new Error('Invalid frequency time');
    return Number(match[1]) * 60 + Number(match[2]);
  };
  const start = minutes(row['start_time']);
  const end = minutes(row['end_time']);
  const seconds = Number(row['headway_secs']);
  if (!Number.isSafeInteger(seconds) || seconds <= 0 || end <= start) {
    throw new Error('Frequency service must have a positive interval and headway');
  }
  const headway = Math.max(1, Math.round(seconds / 60));
  const compatibleEnd = start + Math.ceil((end - start) / headway) * headway;
  if (compatibleEnd > 32_767) throw new Error('Frequency interval exceeds MOTIS time range');
  if (compatibleEnd === end) return { ...row };

  // Nigiri floors the iteration count. Aligning the exclusive end gives it
  // exactly the starts in [start, original end), including the final partial interval.
  // Keep headway, exact_times, trip IDs, and all stop times unchanged.
  return {
    ...row,
    end_time: `${Math.floor(compatibleEnd / 60).toString().padStart(2, '0')}:${(compatibleEnd % 60).toString().padStart(2, '0')}:00`,
  };
}

export async function normalizeMotisFrequencies(directory: string): Promise<number> {
  const path = join(directory, 'frequencies.txt');
  const table = await readCsvIfPresent(path);
  if (!table) return 0;
  let changed = 0;
  const rows = table.rows.map((row) => {
    const normalized = normalizeMotisFrequency(row);
    if (normalized['end_time'] !== row['end_time']) changed += 1;
    return normalized;
  });
  if (changed > 0) await writeCsv(path, table.headers, rows);
  return changed;
}
