import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { getStationByName, parseRailLineCode, RAIL_LINES } from '@metro/shared/utils';

export interface StationCandidateRow {
  lineCode: number;
  name: string;
  latitude: number;
  longitude: number;
  source: 'geosampa' | 'sptrans';
  sourceStopId?: string;
  sourceRouteId?: string;
}

interface CandidateStation {
  lineCode: string;
  stationCode: string;
  name: string;
  latitude: number;
  longitude: number;
  publicStopIds: { sptrans: string[] };
}

/** Candidate points only: this never approves indoor connections or transfers. */
export function buildStationCandidates(rows: readonly StationCandidateRow[], now = new Date()) {
  const groups = new Map<string, StationCandidateRow[]>();
  const unmatched: Array<{ lineCode: number; name: string }> = [];
  for (const row of rows) {
    const station = getStationByName(row.lineCode, row.name);
    if (!station || !validCoordinates(row)) {
      unmatched.push({ lineCode: row.lineCode, name: row.name });
      continue;
    }
    const key = `L${row.lineCode}:${station.code}`;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }

  const stations: CandidateStation[] = [];
  const issues: Array<{ lineCode: string; stationCode: string; reason: string; candidates?: StationCandidateRow[] }> = [];
  for (const line of RAIL_LINES) {
    for (const station of line.stations) {
      const group = groups.get(`${line.lineId}:${station.code}`) ?? [];
      const primary = group.filter((point) => point.source === 'geosampa');
      const candidates = primary.length ? primary : group;
      const points = new Map(candidates.map((point) => [
        `${point.latitude.toFixed(6)},${point.longitude.toFixed(6)}`, point,
      ]));
      if (points.size !== 1) {
        issues.push({
          lineCode: line.lineId,
          stationCode: station.code,
          reason: points.size ? 'Ambiguous line-specific points; select a reviewed point.' : 'No matching point in the imported catalogs.',
          ...(points.size ? { candidates: [...points.values()] } : {}),
        });
        continue;
      }
      const point = [...points.values()][0];
      stations.push({
        lineCode: line.lineId,
        stationCode: station.code,
        name: station.name,
        latitude: point.latitude,
        longitude: point.longitude,
        publicStopIds: {
          sptrans: [...new Set(group.filter((entry) => entry.source === 'sptrans')
            .flatMap((entry) => entry.sourceStopId ? [entry.sourceStopId] : []))],
        },
      });
    }
  }

  return {
    version: 1,
    reviewedAt: null,
    generatedAt: now.toISOString(),
    note: 'Review points, coverage, and unresolved entries before setting reviewedAt. Points identify stations, not entrances or platforms. No transfer edges are inferred.',
    routes: RAIL_LINES.map((line) => ({
      lineCode: line.lineId,
      name: line.fullName,
      routeType: line.code <= 6 || line.code === 15 || line.code === 17 ? 1 : 2,
      color: line.colorHex.replace('#', ''),
      publicRoutes: [...new Set(rows.filter((row) => row.lineCode === line.code && row.source === 'sptrans')
        .flatMap((row) => row.sourceRouteId ? [row.sourceRouteId] : []))]
        .map((routeId) => ({ feedId: 'sptrans', routeId, directions: [] })),
    })),
    stations,
    issues,
    unmatched,
  };
}

function validCoordinates(point: StationCandidateRow): boolean {
  return Number.isFinite(point.latitude) && Math.abs(point.latitude) <= 90 &&
    Number.isFinite(point.longitude) && Math.abs(point.longitude) <= 180;
}

async function readStationCandidates(client: pg.Client): Promise<StationCandidateRow[]> {
  const geometry = await client.query<{
    name: string; line: string | null; line_number: number | null; latitude: number; longitude: number;
  }>(`
    SELECT emt_nome AS name, emt_linha AS line, NULL::integer AS line_number,
      ST_Y(ST_Transform(geom, 4326)) AS latitude,
      ST_X(ST_Transform(geom, 4326)) AS longitude
    FROM external_gpkg.metro_station
    WHERE emt_situac = 'OPERANDO' OR emt_situac IS NULL
    UNION ALL
    SELECT estacao AS name, nm_linha AS line, nr_linha AS line_number,
      ST_Y(ST_Transform(geom, 4326)) AS latitude,
      ST_X(ST_Transform(geom, 4326)) AS longitude
    FROM external_gpkg.trem_station
    WHERE situacao = 'OPERANDO' OR situacao IS NULL
  `);
  const publicStops = await client.query<{
    name: string; route_id: string; route_short_name: string; latitude: number; longitude: number; source_stop_id: string;
  }>(`
    SELECT DISTINCT stop.stop_name AS name, trip.route_id, route.route_short_name,
      stop.stop_lat AS latitude, stop.stop_lon AS longitude,
      stop.source_id AS source_stop_id
    FROM public."Gtfs_Trip" trip
    INNER JOIN public."Gtfs_Route" route
      ON route.route_id = trip.route_id AND route.source_agency = trip.source_agency
    INNER JOIN public."Gtfs_StopTime" times
      ON times.trip_id = trip.trip_id AND times.source_agency = trip.source_agency
    INNER JOIN public."Gtfs_Stop" stop
      ON stop.stop_id = times.stop_id AND stop.source_agency = times.source_agency
    WHERE trip.source_agency = 'sptrans' AND route.route_type IN (0, 1, 2, 5, 7, 12)
  `);
  return [
    ...geometry.rows.flatMap((row) => {
      const code = parseRailLineCode(row.line ?? '', row.line_number);
      return code === undefined ? [] : [{ ...row, lineCode: code, source: 'geosampa' as const }];
    }),
    ...publicStops.rows.flatMap((row) => {
      const code = parseRailLineCode(row.route_short_name) ?? parseRailLineCode(row.route_id) ??
        Number(row.route_id.match(/METR[ÔO]\s*(\d{1,2})/i)?.[1]);
      return !Number.isInteger(code) ? [] : [{ ...row, lineCode: code, source: 'sptrans' as const,
        sourceStopId: row.source_stop_id, sourceRouteId: row.route_id }];
    }),
  ];
}

async function main(): Promise<void> {
  const { values } = parseArgs({ options: { out: { type: 'string' }, help: { type: 'boolean' } }, allowPositionals: false });
  if (values.help) {
    console.log('Usage: bun --env-file=apps/metro-backend/.env tools/routing/export-station-candidates.ts --out NEW_JSON\nReads original, unmerged public station catalogs. Output requires review and contains no inferred transfer paths.');
    return;
  }
  if (!values.out) throw new Error('--out is required');
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 5_000, statement_timeout: 30_000 });
  try {
    await client.connect();
    await client.query('BEGIN READ ONLY');
    const candidates = buildStationCandidates(await readStationCandidates(client));
    await client.query('COMMIT');
    await writeFile(resolve(values.out), `${JSON.stringify(candidates, null, 2)}\n`, { flag: 'wx' });
    console.log(JSON.stringify({ stations: candidates.stations.length, unresolved: candidates.issues.length, unmatchedNames: candidates.unmatched.length }));
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().catch(() => {
    console.error('Station candidate export failed. Check the output path, DATABASE_URL, and imported public station catalogs.');
    process.exitCode = 1;
  });
}
