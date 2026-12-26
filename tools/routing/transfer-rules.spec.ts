import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  validateRoutingTransfers,
  type RoutingItinerary,
  type RoutingLeg,
} from '@metro/shared/routing-contracts';
import { writeCsv, type CsvRow } from './csv';
import type { CoverageMapping } from './prepare-gtfs';
import { buildMotisTransferRules, type VerifiedRailReplacement } from './transfer-rules';

const temporaryDirectories: string[] = [];
const PUBLIC_ROUTE_IDS = ['public1', 'public2'];
const VERIFIED_REPLACEMENTS: readonly VerifiedRailReplacement[] = [
  { routeId: 'public1', lineCode: 'L1', stationCodes: ['A'] },
  { routeId: 'public2', lineCode: 'L2', stationCodes: ['B'] },
];
const mapping: CoverageMapping = {
  version: 1,
  reviewedAt: '2026-10-16',
  routes: PUBLIC_ROUTE_IDS.map((routeId, index) => ({
    lineCode: `L${index + 1}`,
    publicRoutes: [{ feedId: 'sptrans', routeId, directions: [] }],
  })),
  stations: [
    { lineCode: 'L1', stationCode: 'A', publicStopIds: { sptrans: ['A'] } },
    { lineCode: 'L2', stationCode: 'B', publicStopIds: { sptrans: ['B'] } },
  ],
};

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) =>
    rm(path, { recursive: true, force: true }),
  ));
});

async function buildRules(
  row: CsvRow,
  retainedRouteIds: readonly string[] = PUBLIC_ROUTE_IDS,
  replacements: readonly VerifiedRailReplacement[] = VERIFIED_REPLACEMENTS,
) {
  const directory = await mkdtemp(join(tmpdir(), 'metro-transfer-rules-'));
  temporaryDirectories.push(directory);
  const source = join(directory, 'source');
  const prepared = join(directory, 'prepared');
  await mkdir(source);
  await mkdir(prepared);
  await writeCsv(join(source, 'transfers.txt'), Object.keys(row), [row]);
  await writeCsv(join(prepared, 'routes.txt'), ['route_id'],
    retainedRouteIds.map((routeId) => ({ route_id: routeId })),
  );
  await writeCsv(join(prepared, 'trips.txt'), ['trip_id', 'route_id'],
    retainedRouteIds.map((routeId) => ({ trip_id: `${routeId}-trip`, route_id: routeId })),
  );
  return buildMotisTransferRules(
    [{ feedId: 'sptrans', motisTag: 'sptrans', directory: source, preparedDirectory: prepared }],
    mapping,
    new Map([['sptrans', replacements]]),
  );
}

function journey(fromPreferred: boolean, toPreferred: boolean, elapsedSeconds: number): RoutingItinerary {
  const place = (stopId: string) => ({ stopId, label: stopId, latitude: -23.55, longitude: -46.63 });
  const first: RoutingLeg = {
    id: 'first',
    mode: 'RAIL',
    routeId: fromPreferred ? 'preferred_rail:L1' : 'sptrans_public1',
    tripId: fromPreferred ? 'preferred_trip1' : 'sptrans_public1-trip',
    from: place('origin'),
    to: place(fromPreferred ? 'preferred_rail:L1:A' : 'sptrans_A'),
    startTime: '2026-10-16T12:00:00Z',
    endTime: '2026-10-16T12:10:00Z',
    scheduledStartTime: '2026-10-16T12:00:00Z',
    scheduledEndTime: '2026-10-16T12:10:00Z',
    duration: 600,
    realTime: false,
    estimatedTimetable: false,
    intermediateStops: [],
    steps: [],
  };
  const startTime = new Date(Date.parse(first.endTime) + elapsedSeconds * 1000).toISOString();
  const second: RoutingLeg = {
    ...first,
    id: 'second',
    routeId: toPreferred ? 'preferred_rail:L2' : 'sptrans_public2',
    tripId: toPreferred ? 'preferred_trip2' : 'sptrans_public2-trip',
    from: place(toPreferred ? 'preferred_rail:L2:B' : 'sptrans_B'),
    to: place('destination'),
    startTime,
    scheduledStartTime: startTime,
    endTime: '2026-10-16T12:30:00Z',
    scheduledEndTime: '2026-10-16T12:30:00Z',
    duration: (Date.parse('2026-10-16T12:30:00Z') - Date.parse(startTime)) / 1000,
  };
  return {
    id: 'journey', startTime: first.startTime, endTime: second.endTime,
    duration: 1800, transfers: 1, walkingDuration: 0, walkingDistance: 0,
    legs: [first, second],
  };
}

describe('preferred/public transfer-rule combinations', () => {
  for (const routeQualified of [false, true]) {
    test.each([
      { type: '3', label: 'forbidden', elapsed: 300, allowed: false },
      { type: '2', label: 'minimum-time', elapsed: 300, allowed: false },
      { type: '1', label: 'timed', elapsed: 60, allowed: true },
    ])(`enforces $label rules across both feed choices (route-qualified: ${routeQualified})`, async ({ type, elapsed, allowed }) => {
      const { payload, stats } = await buildRules({
        from_stop_id: 'A', to_stop_id: 'B', transfer_type: type,
        ...(type === '2' ? { min_transfer_time: '480' } : {}),
        ...(routeQualified ? { from_route_id: 'public1', to_route_id: 'public2' } : {}),
      });

      expect(payload.rules).toHaveLength(4);
      expect(stats.aliasesWritten).toBe(3);
      for (const fromPreferred of [false, true]) {
        for (const toPreferred of [false, true]) {
          const check = validateRoutingTransfers(
            journey(fromPreferred, toPreferred, elapsed), payload.rules, 120,
          );
          expect(check.allowed).toBe(allowed);
          expect(check.forbidden).toBe(type === '3');
          expect(check.minimumSeconds).toBe(type === '2' ? 480 : 0);
        }
      }
    });
  }

  test('accepts an explicit zero minimum transfer time', async () => {
    const { payload } = await buildRules({
      from_stop_id: 'A', to_stop_id: 'B', transfer_type: '2', min_transfer_time: '0',
    });

    expect(payload.rules).toHaveLength(4);
    expect(payload.rules.every((rule) => rule.minimumSeconds === 0)).toBe(true);
  });

  test.each([
    { label: 'missing', row: { from_stop_id: 'A', to_stop_id: 'B', transfer_type: '2' } },
    { label: 'empty', row: { from_stop_id: 'A', to_stop_id: 'B', transfer_type: '2', min_transfer_time: '' } },
    { label: 'whitespace-only', row: { from_stop_id: 'A', to_stop_id: 'B', transfer_type: '2', min_transfer_time: '  ' } },
  ])('rejects $label type-2 minimum transfer times', async ({ row }) => {
    await expect(buildRules(row)).rejects.toThrow(
      'type-2 transfer needs a valid min_transfer_time from 0 through 86400',
    );
  });

  test.each([
    { retained: ['public1'], count: 2 },
    { retained: ['public2'], count: 2 },
    { retained: [], count: 1 },
  ])('omits removed public route choices: $retained', async ({ retained, count }) => {
    const { payload } = await buildRules({
      from_stop_id: 'A', to_stop_id: 'B', transfer_type: '3',
      from_route_id: 'public1', to_route_id: 'public2',
    }, retained);

    expect(payload.rules).toHaveLength(count);
    for (const rule of payload.rules) {
      if (!retained.includes('public1')) expect(rule.fromStopId).toBe('preferred_rail:L1:A');
      if (!retained.includes('public2')) expect(rule.toStopId).toBe('preferred_rail:L2:B');
    }
  });

  test.each(['from', 'to'] as const)('retains a public %s-trip qualifier when aliasing only the other endpoint', async (side) => {
    const tripId = side === 'from' ? 'public1-trip' : 'public2-trip';
    const { payload } = await buildRules({
      from_stop_id: 'A', to_stop_id: 'B', transfer_type: '3',
      from_route_id: 'public1', to_route_id: 'public2',
      [`${side}_trip_id`]: tripId,
    });

    expect(payload.rules).toHaveLength(2);
    const tripProperty = side === 'from' ? 'fromTripId' : 'toTripId';
    const stopProperty = side === 'from' ? 'fromStopId' : 'toStopId';
    for (const rule of payload.rules) {
      expect(rule[tripProperty]).toBe(`sptrans_${tripId}`);
      expect(rule[stopProperty]).toBe(side === 'from' ? 'sptrans_A' : 'sptrans_B');
    }
    const mixed = journey(side !== 'from', side !== 'to', 300);
    expect(validateRoutingTransfers(mixed, payload.rules, 120).forbidden).toBe(true);
  });

  test('does not guess preferred trip identities for a removed public trip', async () => {
    const { payload } = await buildRules({
      from_stop_id: 'A', to_stop_id: 'B', transfer_type: '3',
      from_trip_id: 'public1-trip',
    }, ['public2']);
    expect(payload.rules).toEqual([]);
  });

  test('does not alias a route without a verified replacement while preserving the other endpoint', async () => {
    const { payload } = await buildRules({
      from_stop_id: 'A', to_stop_id: 'B', transfer_type: '3',
      from_route_id: 'public1', to_route_id: 'public2',
    }, PUBLIC_ROUTE_IDS, [VERIFIED_REPLACEMENTS[1]]);
    expect(payload.rules).toHaveLength(2);
    expect(payload.rules.every((rule) => rule.fromStopId === 'sptrans_A')).toBe(true);
  });

  test.each([false, true])('does not alias a station outside the replaced pattern (route-qualified: %s)', async (routeQualified) => {
    const { payload } = await buildRules({
      from_stop_id: 'A', to_stop_id: 'B', transfer_type: '3',
      ...(routeQualified ? { from_route_id: 'public1', to_route_id: 'public2' } : {}),
    }, PUBLIC_ROUTE_IDS, [
      { routeId: 'public1', lineCode: 'L1', stationCodes: ['OTHER'] },
      VERIFIED_REPLACEMENTS[1],
    ]);

    expect(payload.rules).toHaveLength(2);
    expect(payload.rules.every((rule) => rule.fromStopId === 'sptrans_A')).toBe(true);
    expect(payload.rules.some((rule) => rule.toStopId === 'preferred_rail:L2:B')).toBe(true);
  });
});
