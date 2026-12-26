import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import pg from 'pg';
import {
  getLineCodeByColorName,
  getRailStationIdentityKey,
  getRailStationImageIdentityKey,
  isStationMergeException,
} from '@metro/shared/utils';

export interface ImageAssignment {
  key: string;
  stationIdentity: string;
  position: number;
  lineIds: string[];
  isDefault: boolean;
}

export interface StationCatalogEntry {
  name: string;
  lines: string[];
}

interface Reassignment extends ImageAssignment {
  previousIdentity: string;
  previousPosition: number;
  previousLineIds: string[];
  previousIsDefault: boolean;
}

interface UnresolvedAssignment {
  key: string;
  previousIdentity: string;
  candidates: string[];
}

export function parseAssignments(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Assignments must be an object mapping image keys to catalog identities');
  }
  const entries = Object.entries(value);
  if (entries.some(([key, identity]) => !key || typeof identity !== 'string' || !identity)) {
    throw new Error('Assignments must map each image key to a nonempty identity');
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

/** Build a reviewable plan without guessing the physical station of an unscoped photo. */
export function planLegacyReassignments(
  images: readonly ImageAssignment[],
  stations: readonly StationCatalogEntry[],
  assignments: Readonly<Record<string, string>> = {},
): { changes: Reassignment[]; unresolved: UnresolvedAssignment[] } {
  const targetsByLegacyIdentity = new Map<string, Map<string, Set<string>>>();
  for (const station of stations) {
    if (!isStationMergeException(station.name)) continue;
    const lineIds = new Set(station.lines.flatMap((name) => {
      const code = getLineCodeByColorName(name);
      return code === undefined ? [] : [String(code)];
    }));
    const lineCode = lineIds.size === 1 ? Number([...lineIds][0]) : undefined;
    const identity = getRailStationImageIdentityKey(station.name, lineCode);
    if (!identity) continue;
    const legacy = getRailStationIdentityKey(station.name);
    const targets = targetsByLegacyIdentity.get(legacy) ?? new Map<string, Set<string>>();
    const allowedLines = targets.get(identity) ?? new Set<string>();
    for (const id of lineIds) allowedLines.add(id);
    targets.set(identity, allowedLines);
    targetsByLegacyIdentity.set(legacy, targets);
  }

  const imagesByKey = new Map(images.map((image) => [image.key, image]));
  for (const [key, identity] of Object.entries(assignments)) {
    const image = imagesByKey.get(key);
    if (!image) throw new Error(`Assignment references an unknown image: ${key}`);
    if (image.stationIdentity === identity) continue;
    if (!targetsByLegacyIdentity.get(image.stationIdentity)?.has(identity)) {
      throw new Error(`Assignment is outside the image's station catalog: ${key}`);
    }
  }

  const nextPositions = new Map<string, number>();
  const defaults = new Set<string>();
  for (const image of images) {
    nextPositions.set(image.stationIdentity, Math.max(
      nextPositions.get(image.stationIdentity) ?? 0,
      image.position + 1,
    ));
    if (image.isDefault) defaults.add(image.stationIdentity);
  }

  const changes: Reassignment[] = [];
  const unresolved: UnresolvedAssignment[] = [];
  const orderedImages = [...images].sort((left, right) =>
    left.stationIdentity.localeCompare(right.stationIdentity) ||
    left.position - right.position || left.key.localeCompare(right.key),
  );
  for (const image of orderedImages) {
    const targets = targetsByLegacyIdentity.get(image.stationIdentity);
    if (!targets) {
      // A missing catalog entry must not silently strand a legacy exception.
      if (isStationMergeException(image.stationIdentity) && !/linha\d+$/.test(image.stationIdentity)) {
        unresolved.push({ key: image.key, previousIdentity: image.stationIdentity, candidates: [] });
      }
      continue;
    }
    const candidates = [...targets.keys()];
    const scopedCandidates = candidates.filter((identity) => {
      const allowedLines = targets.get(identity);
      return image.lineIds.every((id) => allowedLines?.has(id));
    });
    const explicit = Object.hasOwn(assignments, image.key) ? assignments[image.key] : undefined;
    const identity = explicit ?? (scopedCandidates.length === 1 ? scopedCandidates[0] : undefined);
    if (!identity) {
      unresolved.push({ key: image.key, previousIdentity: image.stationIdentity, candidates });
      continue;
    }
    const position = nextPositions.get(identity) ?? 0;
    if (!Number.isSafeInteger(position) || position > 2_147_483_647) {
      throw new Error(`Image positions exceed the database range for ${identity}`);
    }
    nextPositions.set(identity, position + 1);
    const isDefault = image.isDefault && !defaults.has(identity);
    if (isDefault) defaults.add(identity);
    changes.push({
      ...image,
      previousIdentity: image.stationIdentity,
      previousPosition: image.position,
      previousLineIds: [...image.lineIds],
      previousIsDefault: image.isDefault,
      stationIdentity: identity,
      position,
      lineIds: image.lineIds.filter((id) => targets.get(identity)?.has(id)),
      isDefault,
    });
  }
  return { changes, unresolved };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      assignments: { type: 'string' },
      apply: { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });
  if (values.help) {
    console.log('Usage: bun --env-file=apps/metro-backend/.env tools/station-images/reassign-legacy-identities.ts [--assignments FILE] [--apply]\nDefaults to a read-only plan. Review every unresolved image before applying.');
    return;
  }
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const assignments = values.assignments
    ? parseAssignments(JSON.parse(await readFile(resolve(values.assignments), 'utf8')) as unknown)
    : {};
  const client = new pg.Client({
    connectionString: process.env.DATABASE_URL,
    connectionTimeoutMillis: 5_000,
    statement_timeout: 30_000,
  });
  try {
    await client.connect();
    await client.query(values.apply ? 'BEGIN' : 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    try {
      if (values.apply) {
        await client.query('LOCK TABLE public.station_images IN SHARE ROW EXCLUSIVE MODE');
        await client.query('LOCK TABLE public.merged_rail_stations IN SHARE MODE');
      }
      const images = await client.query<ImageAssignment>(
        'SELECT key, "stationIdentity", position, "lineIds", "isDefault" FROM public.station_images',
      );
      const stations = await client.query<StationCatalogEntry>(
        'SELECT name, lines FROM public.merged_rail_stations',
      );
      const plan = planLegacyReassignments(images.rows, stations.rows, assignments);
      console.log(JSON.stringify({ apply: values.apply, ...plan }, null, 2));
      if (values.apply && plan.unresolved.length > 0) {
        throw new Error('Unresolved image assignments prevent applying the plan');
      }
      if (values.apply) {
        for (const change of plan.changes) {
          const updated = await client.query(
            'UPDATE public.station_images SET "stationIdentity" = $1, position = $2, "lineIds" = $3, "isDefault" = $4 WHERE key = $5 AND "stationIdentity" = $6',
            [change.stationIdentity, change.position, change.lineIds, change.isDefault, change.key, change.previousIdentity],
          );
          if (updated.rowCount !== 1) throw new Error('Image changed while applying the plan');
        }
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    }
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().catch((error: unknown) => {
    const missingColumn = error !== null && typeof error === 'object' &&
      'code' in error && error.code === '42703';
    console.error(missingColumn
      ? 'Station image reassignment requires the current application schema, including station_images.isDefault. Complete the approved schema upgrade before retrying. No data was changed.'
      : 'Station image reassignment failed. Review the plan, assignment file, current catalog, and database configuration. No partial plan was applied.');
    process.exitCode = 1;
  });
}
