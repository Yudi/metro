import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { forEachCsvRow, readCsvIfPresent, writeCsv, type CsvRow } from './csv';
import type { PreferredFeed } from './gtfs-preferred-calendar';
import { patternKey, groupBy, pathExists } from './gtfs-rail-patterns';

export interface PublicShapeCandidate {
  readonly feedId: string;
  readonly sourceDirectory: string;
  readonly lineCode: string;
  readonly stationCodes: readonly string[];
  readonly shapeIds: readonly string[];
  readonly hasMissingShape: boolean;
}

interface ShapePoint {
  readonly row: CsvRow;
  readonly sequence: number;
  readonly latitude: number;
  readonly longitude: number;
}

interface LoadedShape {
  readonly shapeId: string;
  readonly rows: readonly CsvRow[];
  readonly points: readonly ShapePoint[];
  readonly headers: readonly string[];
}

export interface ShapeAugmentationResult {
  readonly patternsAssigned: number;
  readonly preferredTripsAssigned: number;
  readonly shapeRowsWritten: number;
  readonly skippedPatterns: readonly { lineCode: string; stationCodes: readonly string[]; reason: string }[];
}

export async function attachPublicRailShapes(
  preferredDirectory: string,
  candidates: readonly PublicShapeCandidate[],
  preferred: PreferredFeed,
): Promise<ShapeAugmentationResult> {
  const candidatesByPattern = groupBy(candidates, (candidate) =>
    patternKey(candidate.lineCode, candidate.stationCodes),
  );
  const candidateShapeIdsByFeed = new Map<string, Set<string>>();
  for (const candidate of candidates) {
    const ids = candidateShapeIdsByFeed.get(candidate.feedId) ?? new Set<string>();
    for (const shapeId of candidate.shapeIds) ids.add(shapeId);
    candidateShapeIdsByFeed.set(candidate.feedId, ids);
  }

  const sourceShapesByFeed = new Map<string, Map<string, LoadedShape>>();
  const sourceHeadersByFeed = new Map<string, string[]>();
  for (const [feedId, shapeIds] of candidateShapeIdsByFeed) {
    const sourceDirectory = candidates.find((candidate) => candidate.feedId === feedId)?.sourceDirectory;
    if (!sourceDirectory || shapeIds.size === 0) {
      sourceShapesByFeed.set(feedId, new Map());
      continue;
    }
    const sourcePath = resolve(sourceDirectory, 'shapes.txt');
    if (!(await pathExists(sourcePath))) {
      sourceShapesByFeed.set(feedId, new Map());
      continue;
    }
    const rowsByShapeId = new Map<string, CsvRow[]>();
    let headers: string[] = [];
    await forEachCsvRow(sourcePath, (values) => {
      headers = [...values];
      for (const required of ['shape_id', 'shape_pt_lat', 'shape_pt_lon', 'shape_pt_sequence']) {
        if (!headers.includes(required)) throw new Error(`public ${feedId} shapes.txt is missing ${required}`);
      }
    }, (row) => {
      const shapeId = row['shape_id'];
      if (!shapeId || !shapeIds.has(shapeId)) return;
      const rows = rowsByShapeId.get(shapeId) ?? [];
      rows.push(row);
      rowsByShapeId.set(shapeId, rows);
    });
    sourceHeadersByFeed.set(feedId, headers);
    const loadedShapes = new Map<string, LoadedShape>();
    for (const shapeId of shapeIds) {
      const rows = rowsByShapeId.get(shapeId);
      const loaded = rows ? loadShape(shapeId, rows, headers) : undefined;
      if (loaded) loadedShapes.set(shapeId, loaded);
    }
    sourceShapesByFeed.set(feedId, loadedShapes);
  }

  const skippedPatterns: ShapeAugmentationResult['skippedPatterns'][number][] = [];
  const resolvedShapes = new Map<string, { sourceFeedId: string; shape: LoadedShape }>();
  for (const [key, patternCandidates] of candidatesByPattern) {
    const first = patternCandidates[0];
    if (!first) continue;
    const skip = (reason: string): void => {
      skippedPatterns.push({ lineCode: first.lineCode, stationCodes: first.stationCodes, reason });
    };
    if (patternCandidates.some((candidate) => candidate.hasMissingShape || candidate.shapeIds.length === 0)) {
      skip('one or more replaced public trips have no shape_id');
      continue;
    }
    const variants: Array<{ feedId: string; shape: LoadedShape }> = [];
    let missingVariant = false;
    for (const candidate of patternCandidates) {
      const feedShapes = sourceShapesByFeed.get(candidate.feedId);
      for (const shapeId of candidate.shapeIds) {
        const shape = feedShapes?.get(shapeId);
        if (!shape) {
          missingVariant = true;
          break;
        }
        variants.push({ feedId: candidate.feedId, shape });
      }
      if (missingVariant) break;
    }
    if (missingVariant || variants.length === 0) {
      skip('a public shape is missing or invalid');
      continue;
    }
    const signature = geometrySignature(variants[0]?.shape.points ?? []);
    if (variants.some((variant) => geometrySignature(variant.shape.points) !== signature)) {
      skip('public shape variants disagree');
      continue;
    }
    variants.sort((left, right) =>
      left.feedId.localeCompare(right.feedId) || left.shape.shapeId.localeCompare(right.shape.shapeId),
    );
    const selected = variants[0];
    if (selected) resolvedShapes.set(key, { sourceFeedId: selected.feedId, shape: selected.shape });
  }

  if (resolvedShapes.size === 0) {
    return { patternsAssigned: 0, preferredTripsAssigned: 0, shapeRowsWritten: 0, skippedPatterns };
  }

  const tripsPath = resolve(preferredDirectory, 'trips.txt');
  const { trips, tripsByPattern } = preferred;
  const preferredShapeTable = await readCsvIfPresent(resolve(preferredDirectory, 'shapes.txt'));
  const existingShapeIds = new Set(preferredShapeTable?.rows.map((row) => row['shape_id']) ?? []);
  const tripsToUpdate = new Map<string, string>();
  const shapeRowsToAppend = new Map<string, CsvRow[]>();
  const sourceHeadersToAppend = new Map<string, string[]>();
  let patternsAssigned = 0;
  for (const [key, resolved] of resolvedShapes) {
    const matchingTrips = tripsByPattern.get(key) ?? [];
    if (matchingTrips.length === 0) {
      const candidate = candidatesByPattern.get(key)?.[0];
      if (candidate) {
        skippedPatterns.push({
          lineCode: candidate.lineCode,
          stationCodes: candidate.stationCodes,
          reason: 'preferred export has no exact ordered pattern',
        });
      }
      continue;
    }
    const generatedShapeId = namespacedShapeId(resolved.sourceFeedId, resolved.shape.shapeId);
    if (existingShapeIds.has(generatedShapeId)) {
      const candidate = candidatesByPattern.get(key)?.[0];
      if (candidate) {
        skippedPatterns.push({
          lineCode: candidate.lineCode,
          stationCodes: candidate.stationCodes,
          reason: 'generated public shape ID already exists in preferred geometry',
        });
      }
      continue;
    }
    let assignedForPattern = false;
    for (const trip of matchingTrips) {
      const tripId = trip['trip_id'];
      if (!tripId || trip['shape_id']?.trim()) continue;
      tripsToUpdate.set(tripId, generatedShapeId);
      assignedForPattern = true;
    }
    if (!assignedForPattern) continue;
    patternsAssigned += 1;
    shapeRowsToAppend.set(generatedShapeId, resolved.shape.rows.map((row) => ({ ...row, shape_id: generatedShapeId })));
    const sourceHeaders = sourceHeadersByFeed.get(resolved.sourceFeedId);
    if (sourceHeaders) sourceHeadersToAppend.set(generatedShapeId, sourceHeaders);
  }

  if (tripsToUpdate.size === 0) {
    return { patternsAssigned: 0, preferredTripsAssigned: 0, shapeRowsWritten: 0, skippedPatterns };
  }
  const tripHeaders = trips.headers.includes('shape_id') ? trips.headers : [...trips.headers, 'shape_id'];
  await writeCsv(tripsPath, tripHeaders, trips.rows.map((trip) => {
    const shapeId = tripsToUpdate.get(trip['trip_id']);
    return shapeId ? { ...trip, shape_id: shapeId } : trip;
  }));

  const shapeHeaders = uniqueStrings([
    ...(preferredShapeTable?.headers ?? []),
    ...[...sourceHeadersToAppend.values()].flat(),
  ]);
  const existingRows = preferredShapeTable?.rows ?? [];
  const appendedRows = [...shapeRowsToAppend.values()].flat();
  if (shapeHeaders.length === 0) throw new Error('no GTFS shape headers are available for preferred rail geometry');
  await writeCsv(resolve(preferredDirectory, 'shapes.txt'), shapeHeaders, [...existingRows, ...appendedRows]);
  return {
    patternsAssigned,
    preferredTripsAssigned: tripsToUpdate.size,
    shapeRowsWritten: appendedRows.length,
    skippedPatterns,
  };
}

function loadShape(shapeId: string, rows: readonly CsvRow[], headers: readonly string[]): LoadedShape | undefined {
  if (rows.length < 2) return undefined;
  const points: ShapePoint[] = [];
  const seenSequences = new Set<number>();
  for (const row of rows) {
    const sequence = Number(row['shape_pt_sequence']);
    const latitude = Number(row['shape_pt_lat']);
    const longitude = Number(row['shape_pt_lon']);
    if (
      !Number.isSafeInteger(sequence) || sequence < 0 || seenSequences.has(sequence) ||
      !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
      !Number.isFinite(longitude) || longitude < -180 || longitude > 180
    ) {
      return undefined;
    }
    seenSequences.add(sequence);
    points.push({ row, sequence, latitude, longitude });
  }
  points.sort((left, right) => left.sequence - right.sequence);
  return { shapeId, rows: points.map((point) => point.row), points, headers: [...headers] };
}

function geometrySignature(points: readonly ShapePoint[]): string {
  return JSON.stringify(points.map((point) => [point.sequence, point.latitude, point.longitude]));
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function namespacedShapeId(feedId: string, sourceShapeId: string): string {
  const digest = createHash('sha256').update(`${feedId}\u0000${sourceShapeId}`).digest('hex').slice(0, 16);
  return `public_${feedId}_${digest}`;
}
