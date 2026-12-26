import { access } from 'node:fs/promises';
import type { CsvRow } from './csv';

export function routeLineCode(routeId: string): string | undefined {
  const match = /^rail:([A-Za-z0-9_-]+)$/.exec(routeId);
  return match?.[1];
}

export function railStationCode(stopId: string, lineCode: string | undefined): string | undefined {
  if (!lineCode) return undefined;
  const prefix = `rail:${lineCode}:`;
  return stopId.startsWith(prefix) ? stopId.slice(prefix.length) : undefined;
}

export function patternKey(lineCode: string, stationCodes: readonly string[]): string {
  return `${lineCode}\u0000${JSON.stringify(stationCodes)}`;
}

export function groupBy<T>(values: readonly T[], keyFor: (value: T) => string): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const value of values) {
    const key = keyFor(value);
    const group = grouped.get(key) ?? [];
    group.push(value);
    grouped.set(key, group);
  }
  return grouped;
}

export function sameSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
  return left.size === right.size && [...left].every((value) => right.has(value));
}

export async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export function uniqueBy(rows: readonly CsvRow[], field: string, label: string): Map<string, CsvRow> {
  const result = new Map<string, CsvRow>();
  for (const row of rows) {
    const key = row[field];
    if (!key) throw new Error(`${label} row has no ${field}`);
    if (result.has(key)) throw new Error(`duplicate ${label} ${key}`);
    result.set(key, row);
  }
  return result;
}

export function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${label} must be an object`);
  return value as Record<string, unknown>;
}

export function asArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  return value;
}

export function asText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} must be a nonempty string`);
  return value.trim();
}

export function asId(value: unknown, label: string): string {
  const result = asText(value, label);
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(result)) throw new Error(`${label} must be a safe identifier`);
  return result;
}

export function validIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  return new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}
