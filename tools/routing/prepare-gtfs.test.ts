import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readCsv, writeCsv, type CsvRow } from './csv';
import { activeDatesForService } from './gtfs-calendar';
import {
  prepareRoutingFeeds,
  validateCoverageMapping,
  type CoverageMapping,
} from './prepare-gtfs';

const FIXED_NOW = new Date('2026-10-16T12:00:00.000Z');
const SERVICE_START = '2026-10-12';
const SERVICE_END = '2026-10-18';
const WEEKDAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe('prepareRoutingFeeds', () => {
  test('replaces only a complete direction within preferred dates and preserves bus and optional records', async () => {
    const root = await makeTempDirectory();
    const publicDirectory = join(root, 'source');
    const preferredDirectory = join(root, 'preferred-source');
    const outputDirectory = join(root, 'prepared');
    await writePublicFeed(publicDirectory, { laterEnd: true, includeReverseRail: true });
    await rm(join(publicDirectory, 'calendar_dates.txt'));
    await writePreferredFeed(preferredDirectory, [['A', 'B']]);
    const mapping = makeMapping();

    const result = await prepareRoutingFeeds({
      publicFeeds: [{ feedId: 'sptrans', directory: publicDirectory }],
      preferredRailDirectory: preferredDirectory,
      mapping,
      outputDirectory,
      now: FIXED_NOW,
      maxPreferredAgeHours: 168,
    });

    expect(result.manifest.preferredValidThrough).toBe(SERVICE_END);

    expect(result.coverageChanges).toContainEqual(expect.objectContaining({
      routeId: 'rail-public',
      directionId: '0',
      status: 'replaced on preferred-feed dates',
    }));
    expect(result.coverageChanges).toContainEqual(expect.objectContaining({
      routeId: 'rail-public',
      directionId: '1',
      status: 'kept: direction not reviewed complete',
    }));

    const preparedDirectory = join(outputDirectory, 'feeds', 'sptrans');
    const preparedTrips = (await readCsv(join(preparedDirectory, 'trips.txt'))).rows;
    expect(preparedTrips.map((row) => row['trip_id'])).toEqual(['rail-forward', 'rail-reverse', 'bus-trip']);
    expect(preparedTrips.find((row) => row['trip_id'] === 'rail-forward')?.['service_id']).toContain('__preferred_');
    expect(preparedTrips.find((row) => row['trip_id'] === 'rail-reverse')?.['service_id']).toBe('rail-week');
    expect(preparedTrips.find((row) => row['trip_id'] === 'bus-trip')?.['service_id']).toBe('bus-week');

    const calendars = (await readCsv(join(preparedDirectory, 'calendar.txt'))).rows;
    const forwardCloneId = preparedTrips.find((row) => row['trip_id'] === 'rail-forward')?.['service_id'];
    expect(calendars.some((row) => row['service_id'] === forwardCloneId)).toBe(true);
    const exceptions = (await readCsv(join(preparedDirectory, 'calendar_dates.txt'))).rows;
    expect(exceptions.filter((row) => row['service_id'] === forwardCloneId && row['exception_type'] === '2')).toHaveLength(7);
    expect(exceptions.some((row) => row['service_id'] === 'bus-week')).toBe(false);
    const preparedCalendars = await readCsv(join(preparedDirectory, 'calendar.txt'));
    const preparedExceptions = await readCsv(join(preparedDirectory, 'calendar_dates.txt'));
    expect(activeDatesForService(forwardCloneId ?? '', preparedCalendars, preparedExceptions).has('2026-10-16')).toBe(false);
    expect(activeDatesForService('bus-week', preparedCalendars, preparedExceptions).has('2026-10-16')).toBe(true);

    const busStopTimes = (await readCsv(join(preparedDirectory, 'stop_times.txt'))).rows
      .filter((row) => row['trip_id'] === 'bus-trip');
    expect(busStopTimes).toEqual([
      { trip_id: 'bus-trip', arrival_time: '08:00:00', departure_time: '08:00:00', stop_id: 'B1', stop_sequence: '1' },
      { trip_id: 'bus-trip', arrival_time: '08:10:00', departure_time: '08:10:00', stop_id: 'B2', stop_sequence: '2' },
    ]);
    expect((await readCsv(join(preparedDirectory, 'routes.txt'))).rows.find((row) => row['route_id'] === 'bus-route')).toBeDefined();
    expect(await readFile(join(preparedDirectory, 'pathways.txt'), 'utf8')).toBe(
      await readFile(join(publicDirectory, 'pathways.txt'), 'utf8'),
    );
    expect(await readFile(join(preparedDirectory, 'levels.txt'), 'utf8')).toBe(
      await readFile(join(publicDirectory, 'levels.txt'), 'utf8'),
    );
    expect(await readFile(join(outputDirectory, 'feeds', 'preferred', 'stops.txt'), 'utf8')).toContain('rail:L1:A');

    const transferRules = JSON.parse(await readFile(join(outputDirectory, 'transfer-rules.json'), 'utf8')) as {
      version: number;
      rules: Array<Record<string, unknown>>;
    };
    expect(transferRules.version).toBe(1);
    expect(transferRules.rules).toContainEqual(expect.objectContaining({
      fromStopId: 'sptrans_B1',
      toStopId: 'sptrans_P1',
      type: 'MINIMUM_TIME',
      minimumSeconds: 120,
    }));
    expect(transferRules.rules).toContainEqual(expect.objectContaining({
      fromStopId: 'sptrans_P1',
      toStopId: 'sptrans_P2',
      type: 'FORBIDDEN',
    }));
    expect(transferRules.rules).toContainEqual(expect.objectContaining({
      fromStopId: 'sptrans_B2',
      toStopId: 'sptrans_P1',
      type: 'ALLOWED',
    }));
    expect(transferRules.rules).toContainEqual({
      fromStopId: 'preferred_rail:L1:A',
      toStopId: 'preferred_rail:L1:B',
      type: 'FORBIDDEN',
    });
    expect(transferRules.rules).toContainEqual({
      fromStopId: 'sptrans_B1',
      toStopId: 'preferred_rail:L1:A',
      type: 'MINIMUM_TIME',
      minimumSeconds: 120,
    });
    expect(transferRules.rules).toContainEqual({
      fromStopId: 'sptrans_B2',
      toStopId: 'preferred_rail:L1:A',
      type: 'ALLOWED',
    });
  });

  test('removes fully replaced rail trips and associated records while retaining bus data', async () => {
    const root = await makeTempDirectory();
    const publicDirectory = join(root, 'source');
    const preferredDirectory = join(root, 'preferred-source');
    const outputDirectory = join(root, 'prepared');
    await writePublicFeed(publicDirectory, { laterEnd: false, includeReverseRail: false });
    await writePreferredFeed(preferredDirectory, [['A', 'B']]);
    const mapping = makeMapping();

    await prepareRoutingFeeds({
      publicFeeds: [{ feedId: 'sptrans', directory: publicDirectory }],
      preferredRailDirectory: preferredDirectory,
      mapping,
      outputDirectory,
      now: FIXED_NOW,
      maxPreferredAgeHours: 168,
    });

    const preparedDirectory = join(outputDirectory, 'feeds', 'sptrans');
    const trips = (await readCsv(join(preparedDirectory, 'trips.txt'))).rows;
    expect(trips.map((row) => row['trip_id'])).toEqual(['bus-trip']);
    expect((await readCsv(join(preparedDirectory, 'stop_times.txt'))).rows.every((row) => row['trip_id'] === 'bus-trip')).toBe(true);
    expect((await readCsv(join(preparedDirectory, 'frequencies.txt'))).rows).toEqual([
      { trip_id: 'bus-trip', start_time: '08:00:00', end_time: '09:00:00', headway_secs: '600' },
    ]);
    expect((await readCsv(join(preparedDirectory, 'routes.txt'))).rows.map((row) => row['route_id'])).toEqual(['bus-route']);
    expect((await readCsv(join(preparedDirectory, 'fare_rules.txt'))).rows).toEqual([
      { fare_id: 'bus-fare', route_id: 'bus-route' },
    ]);
    expect((await readCsv(join(preparedDirectory, 'calendar.txt'))).rows.map((row) => row['service_id'])).toEqual(['bus-week']);
    expect(await readFile(join(preparedDirectory, 'pathways.txt'), 'utf8')).toContain('entrance');

    const transferRules = JSON.parse(await readFile(join(outputDirectory, 'transfer-rules.json'), 'utf8')) as {
      rules: Array<Record<string, unknown>>;
    };
    expect(transferRules.rules.some((rule) => rule['type'] === 'FORBIDDEN')).toBe(true);
    expect(transferRules.rules).toContainEqual(expect.objectContaining({
      fromStopId: 'preferred_rail:L1:A',
      toStopId: 'preferred_rail:L1:B',
      type: 'FORBIDDEN',
    }));
    expect(transferRules.rules).toContainEqual(expect.objectContaining({
      fromStopId: 'sptrans_B2',
      toStopId: 'preferred_rail:L1:A',
      type: 'ALLOWED',
    }));
    expect(transferRules.rules.some((rule) => rule['fromTripId'] === 'sptrans_rail-forward')).toBe(false);
  });

  test.each([
    { laterEnd: false, includeReverseRail: false },
    { laterEnd: true, includeReverseRail: false },
    { laterEnd: false, includeReverseRail: true },
    { laterEnd: true, includeReverseRail: true },
  ])('preserves route-qualified transfer rules (later dates: $laterEnd, uncovered reverse: $includeReverseRail)', async ({ laterEnd, includeReverseRail }) => {
    const root = await makeTempDirectory();
    const publicDirectory = join(root, 'source');
    const preferredDirectory = join(root, 'preferred-source');
    const outputDirectory = join(root, 'prepared');
    await writePublicFeed(publicDirectory, { laterEnd, includeReverseRail });
    await writePreferredFeed(preferredDirectory, [['A', 'B']]);
    await writeCsv(join(publicDirectory, 'transfers.txt'), [
      'from_stop_id', 'to_stop_id', 'from_route_id', 'to_route_id',
      'from_trip_id', 'transfer_type', 'min_transfer_time',
    ], [
      {
        from_stop_id: 'P2', to_stop_id: 'B2',
        from_route_id: 'rail-public', to_route_id: 'bus-route', transfer_type: '3',
      },
      {
        from_stop_id: 'B1', to_stop_id: 'P1',
        from_route_id: 'bus-route', to_route_id: 'rail-public',
        from_trip_id: 'bus-trip', transfer_type: '2', min_transfer_time: '300',
      },
      {
        from_stop_id: 'P2', to_stop_id: 'B2',
        from_trip_id: 'rail-forward', transfer_type: '3',
      },
    ]);

    await prepareRoutingFeeds({
      publicFeeds: [{ feedId: 'sptrans', directory: publicDirectory }],
      preferredRailDirectory: preferredDirectory,
      mapping: makeMapping({ includeIncompleteReverse: includeReverseRail }),
      outputDirectory,
      now: FIXED_NOW,
      maxPreferredAgeHours: 168,
    });

    const { rules } = JSON.parse(
      await readFile(join(outputDirectory, 'transfer-rules.json'), 'utf8'),
    ) as { rules: Array<Record<string, unknown>> };
    expect(rules).toContainEqual({
      fromStopId: 'preferred_rail:L1:B', toStopId: 'sptrans_B2',
      fromRouteId: 'preferred_rail:L1', toRouteId: 'sptrans_bus-route',
      type: 'FORBIDDEN',
    });
    expect(rules).toContainEqual({
      fromStopId: 'sptrans_B1', toStopId: 'preferred_rail:L1:A',
      fromRouteId: 'sptrans_bus-route', toRouteId: 'preferred_rail:L1',
      fromTripId: 'sptrans_bus-trip', type: 'MINIMUM_TIME', minimumSeconds: 300,
    });
    const originalRestriction = {
      fromStopId: 'sptrans_P2', toStopId: 'sptrans_B2',
      fromRouteId: 'sptrans_rail-public', toRouteId: 'sptrans_bus-route',
      type: 'FORBIDDEN',
    };
    if (laterEnd || includeReverseRail) expect(rules).toContainEqual(originalRestriction);
    else expect(rules).not.toContainEqual(originalRestriction);
    expect(rules.some((rule) => rule['fromTripId'] === 'sptrans_rail-forward')).toBe(laterEnd);
    expect(rules.some((rule) =>
      rule['fromStopId'] === 'preferred_rail:L1:B' && rule['fromTripId'] !== undefined,
    )).toBe(false);
  });

  test('public-only mode writes feeds and tagged transfer rules without changing source files', async () => {
    const root = await makeTempDirectory();
    const publicDirectory = join(root, 'source');
    const outputDirectory = join(root, 'prepared');
    await writePublicFeed(publicDirectory, { laterEnd: true, includeReverseRail: true });
    const before = await readFile(join(publicDirectory, 'trips.txt'), 'utf8');

    await prepareRoutingFeeds({
      publicFeeds: [{ feedId: 'artesp', motisTag: 'artesp', directory: publicDirectory }],
      outputDirectory,
      now: FIXED_NOW,
      maxPreferredAgeHours: 168,
    });

    expect(await readFile(join(outputDirectory, 'feeds', 'artesp', 'trips.txt'), 'utf8')).toBe(before);
    const transferRules = JSON.parse(await readFile(join(outputDirectory, 'transfer-rules.json'), 'utf8')) as {
      rules: Array<Record<string, unknown>>;
    };
    expect(transferRules.rules).toContainEqual(expect.objectContaining({
      fromStopId: 'artesp_B1',
      toStopId: 'artesp_P1',
      type: 'MINIMUM_TIME',
      minimumSeconds: 120,
    }));
    await expect(readFile(join(outputDirectory, 'feeds', 'preferred', 'routes.txt'), 'utf8')).rejects.toBeDefined();
  });

  test('reuses exact public rail shapes for matching preferred trips and preserves existing preferred geometry', async () => {
    const root = await makeTempDirectory();
    const publicDirectory = join(root, 'source');
    const preferredDirectory = join(root, 'preferred-source');
    const outputDirectory = join(root, 'prepared');
    await writePublicFeed(publicDirectory, { laterEnd: true, includeReverseRail: true });
    await writeShapeTables(publicDirectory);
    await writePreferredFeed(preferredDirectory, [['A', 'B']]);
    const preferredTrips = await readCsv(join(preferredDirectory, 'trips.txt'));
    await writeCsv(join(preferredDirectory, 'trips.txt'), [...preferredTrips.headers, 'shape_id'], preferredTrips.rows.map((trip) => ({
      ...trip,
      shape_id: trip['trip_id'] === 'preferred-0-monday' ? 'preferred-existing' : '',
    })));
    const existingPreferredShape = {
      shape_id: 'preferred-existing',
      shape_pt_lat: '-23.4',
      shape_pt_lon: '-46.4',
      shape_pt_sequence: '1',
    };
    await writeCsv(join(preferredDirectory, 'shapes.txt'), ['shape_id', 'shape_pt_lat', 'shape_pt_lon', 'shape_pt_sequence'], [
      existingPreferredShape,
      { ...existingPreferredShape, shape_pt_lon: '-46.3', shape_pt_sequence: '2' },
    ]);
    const originalPublicShapes = await readFile(join(publicDirectory, 'shapes.txt'), 'utf8');
    const mapping = makeMapping();

    const result = await prepareRoutingFeeds({
      publicFeeds: [{ feedId: 'sptrans', directory: publicDirectory }],
      preferredRailDirectory: preferredDirectory,
      mapping,
      outputDirectory,
      now: FIXED_NOW,
      maxPreferredAgeHours: 168,
    });

    expect(result.manifest['shapeAugmentation']).toEqual(expect.objectContaining({
      patternsAssigned: 1,
      preferredTripsAssigned: 6,
      shapeRowsWritten: 3,
      skippedPatterns: [],
    }));
    const preparedPreferred = join(outputDirectory, 'feeds', 'preferred');
    const preparedPreferredTrips = (await readCsv(join(preparedPreferred, 'trips.txt'))).rows;
    const preservedTrip = preparedPreferredTrips.find((trip) => trip['trip_id'] === 'preferred-0-monday');
    const newlyShapedTrips = preparedPreferredTrips.filter((trip) => trip['trip_id'] !== 'preferred-0-monday');
    expect(preservedTrip?.['shape_id']).toBe('preferred-existing');
    expect(new Set(newlyShapedTrips.map((trip) => trip['shape_id'])).size).toBe(1);
    const generatedShapeId = newlyShapedTrips[0]?.['shape_id'] ?? '';
    expect(generatedShapeId).toMatch(/^public_sptrans_[a-f0-9]{16}$/);
    const preferredShapes = (await readCsv(join(preparedPreferred, 'shapes.txt'))).rows;
    expect(preferredShapes.filter((shape) => shape['shape_id'] === 'preferred-existing')).toEqual([
      existingPreferredShape,
      { ...existingPreferredShape, shape_pt_lon: '-46.3', shape_pt_sequence: '2' },
    ]);
    expect(preferredShapes.filter((shape) => shape['shape_id'] === generatedShapeId).map((shape) => [
      shape['shape_pt_lat'], shape['shape_pt_lon'], shape['shape_pt_sequence'],
    ])).toEqual([
      ['-23.5', '-46.6', '1'],
      ['-23.505', '-46.605', '2'],
      ['-23.51', '-46.61', '3'],
    ]);
    expect(preferredShapes.some((shape) => shape['shape_pt_lat'] === '-23.52' && shape['shape_pt_lon'] === '-46.62')).toBe(false);

    const preparedPublic = join(outputDirectory, 'feeds', 'sptrans');
    expect(await readFile(join(preparedPublic, 'shapes.txt'), 'utf8')).toBe(originalPublicShapes);
    const originalPublicTrips = (await readCsv(join(publicDirectory, 'trips.txt'))).rows;
    const preparedPublicTrips = (await readCsv(join(preparedPublic, 'trips.txt'))).rows;
    expect(preparedPublicTrips.find((trip) => trip['trip_id'] === 'bus-trip')).toEqual(
      originalPublicTrips.find((trip) => trip['trip_id'] === 'bus-trip'),
    );
    expect(preparedPublicTrips.find((trip) => trip['trip_id'] === 'rail-forward')?.['shape_id']).toBe('rail-curve-forward');
  });

  test('leaves preferred geometry unfilled when public rail shape variants disagree', async () => {
    const root = await makeTempDirectory();
    const publicDirectory = join(root, 'source');
    const preferredDirectory = join(root, 'preferred-source');
    const outputDirectory = join(root, 'prepared');
    await writePublicFeed(publicDirectory, { laterEnd: false, includeReverseRail: false });
    const trips = await readCsv(join(publicDirectory, 'trips.txt'));
    await writeCsv(join(publicDirectory, 'trips.txt'), [...trips.headers, 'shape_id'], [
      ...trips.rows.map((trip) => ({ ...trip, shape_id: trip['trip_id'] === 'bus-trip' ? 'bus-shape' : 'rail-shape-one' })),
      { route_id: 'rail-public', service_id: 'rail-week', trip_id: 'rail-forward-alt', trip_headsign: 'B', direction_id: '0', shape_id: 'rail-shape-two' },
    ]);
    const stopTimes = await readCsv(join(publicDirectory, 'stop_times.txt'));
    await writeCsv(join(publicDirectory, 'stop_times.txt'), stopTimes.headers, [
      ...stopTimes.rows,
      { trip_id: 'rail-forward-alt', arrival_time: '08:01:00', departure_time: '08:01:00', stop_id: 'P1', stop_sequence: '1' },
      { trip_id: 'rail-forward-alt', arrival_time: '08:06:00', departure_time: '08:06:00', stop_id: 'P2', stop_sequence: '2' },
    ]);
    await writeCsv(join(publicDirectory, 'shapes.txt'), ['shape_id', 'shape_pt_lat', 'shape_pt_lon', 'shape_pt_sequence'], [
      { shape_id: 'rail-shape-one', shape_pt_lat: '-23.5', shape_pt_lon: '-46.6', shape_pt_sequence: '1' },
      { shape_id: 'rail-shape-one', shape_pt_lat: '-23.505', shape_pt_lon: '-46.605', shape_pt_sequence: '2' },
      { shape_id: 'rail-shape-one', shape_pt_lat: '-23.51', shape_pt_lon: '-46.61', shape_pt_sequence: '3' },
      { shape_id: 'rail-shape-two', shape_pt_lat: '-23.5', shape_pt_lon: '-46.6', shape_pt_sequence: '1' },
      { shape_id: 'rail-shape-two', shape_pt_lat: '-23.506', shape_pt_lon: '-46.602', shape_pt_sequence: '2' },
      { shape_id: 'rail-shape-two', shape_pt_lat: '-23.51', shape_pt_lon: '-46.61', shape_pt_sequence: '3' },
      { shape_id: 'bus-shape', shape_pt_lat: '-23.52', shape_pt_lon: '-46.62', shape_pt_sequence: '1' },
      { shape_id: 'bus-shape', shape_pt_lat: '-23.53', shape_pt_lon: '-46.63', shape_pt_sequence: '2' },
    ]);
    await writePreferredFeed(preferredDirectory, [['A', 'B']]);

    const result = await prepareRoutingFeeds({
      publicFeeds: [{ feedId: 'sptrans', directory: publicDirectory }],
      preferredRailDirectory: preferredDirectory,
      mapping: makeMapping(),
      outputDirectory,
      now: FIXED_NOW,
      maxPreferredAgeHours: 168,
    });

    const augmentation = result.manifest['shapeAugmentation'] as { skippedPatterns: Array<{ reason: string }> };
    expect(augmentation.skippedPatterns).toContainEqual(expect.objectContaining({ reason: 'public shape variants disagree' }));
    const preparedPreferred = join(outputDirectory, 'feeds', 'preferred');
    await expect(readFile(join(preparedPreferred, 'shapes.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    const preparedPreferredTrips = (await readCsv(join(preparedPreferred, 'trips.txt'))).rows;
    expect(preparedPreferredTrips.every((trip) => !trip['shape_id'])).toBe(true);
  });

  test('rejects a stale preferred export instead of silently repeating it', async () => {
    const root = await makeTempDirectory();
    const publicDirectory = join(root, 'source');
    const preferredDirectory = join(root, 'preferred-source');
    await writePublicFeed(publicDirectory, { laterEnd: false, includeReverseRail: false });
    await writePreferredFeed(preferredDirectory, [['A', 'B']], { generatedAt: '2026-10-01T12:00:00.000Z' });
    await expect(prepareRoutingFeeds({
      publicFeeds: [{ feedId: 'sptrans', directory: publicDirectory }],
      preferredRailDirectory: preferredDirectory,
      mapping: makeMapping(),
      outputDirectory: join(root, 'prepared'),
      now: FIXED_NOW,
      maxPreferredAgeHours: 24,
    })).rejects.toThrow('older than 24 hours');
  });
});

function makeMapping(options: { includeIncompleteReverse?: boolean } = {}): CoverageMapping {
  return validateCoverageMapping({
    version: 1,
    reviewedAt: '2026-10-16',
    routes: [{
      lineCode: 'L1',
      publicRoutes: [{
        feedId: 'sptrans',
        routeId: 'rail-public',
        directions: [
          { directionId: '0', stationCodes: ['A', 'B'], complete: true },
          ...(options.includeIncompleteReverse
            ? [{ directionId: '1', stationCodes: ['B', 'A'], complete: false }]
            : []),
        ],
      }],
    }],
    stations: [
      { lineCode: 'L1', stationCode: 'A', publicStopIds: { sptrans: ['P1'] } },
      { lineCode: 'L1', stationCode: 'B', publicStopIds: { sptrans: ['P2'] } },
    ],
  });
}

async function writePublicFeed(
  directory: string,
  options: { laterEnd: boolean; includeReverseRail: boolean },
): Promise<void> {
  await mkdir(directory, { recursive: true });
  const routeRows = [
    { route_id: 'rail-public', route_short_name: 'R1', route_type: '1' },
    { route_id: 'bus-route', route_short_name: 'B1', route_type: '3' },
  ];
  const tripRows: CsvRow[] = [
    { route_id: 'rail-public', service_id: 'rail-week', trip_id: 'rail-forward', trip_headsign: 'B', direction_id: '0' },
    ...(options.includeReverseRail
      ? [{ route_id: 'rail-public', service_id: 'rail-week', trip_id: 'rail-reverse', trip_headsign: 'A', direction_id: '1' }]
      : []),
    { route_id: 'bus-route', service_id: 'bus-week', trip_id: 'bus-trip', trip_headsign: 'Bus terminal', direction_id: '0' },
  ];
  const stopTimeRows: CsvRow[] = [
    { trip_id: 'rail-forward', arrival_time: '08:00:00', departure_time: '08:00:00', stop_id: 'P1', stop_sequence: '1' },
    { trip_id: 'rail-forward', arrival_time: '08:05:00', departure_time: '08:05:00', stop_id: 'P2', stop_sequence: '2' },
    ...(options.includeReverseRail
      ? [
          { trip_id: 'rail-reverse', arrival_time: '08:10:00', departure_time: '08:10:00', stop_id: 'P2', stop_sequence: '1' },
          { trip_id: 'rail-reverse', arrival_time: '08:15:00', departure_time: '08:15:00', stop_id: 'P1', stop_sequence: '2' },
        ]
      : []),
    { trip_id: 'bus-trip', arrival_time: '08:00:00', departure_time: '08:00:00', stop_id: 'B1', stop_sequence: '1' },
    { trip_id: 'bus-trip', arrival_time: '08:10:00', departure_time: '08:10:00', stop_id: 'B2', stop_sequence: '2' },
  ];
  const railEnd = options.laterEnd ? '20261025' : '20261018';
  const calendarRows = [
    { service_id: 'rail-week', monday: '1', tuesday: '1', wednesday: '1', thursday: '1', friday: '1', saturday: '1', sunday: '1', start_date: '20261012', end_date: railEnd },
    { service_id: 'bus-week', monday: '1', tuesday: '1', wednesday: '1', thursday: '1', friday: '1', saturday: '1', sunday: '1', start_date: '20261012', end_date: '20261025' },
  ];
  const transferRows = [
    { from_stop_id: 'B1', to_stop_id: 'P1', transfer_type: '2', min_transfer_time: '120' },
    { from_stop_id: 'P1', to_stop_id: 'P2', transfer_type: '3' },
    { from_stop_id: 'B2', to_stop_id: 'P1', transfer_type: '0' },
    { from_stop_id: 'B1', to_stop_id: 'P2', transfer_type: '1' },
    { from_stop_id: 'P2', to_stop_id: 'B2', transfer_type: '4', from_trip_id: 'rail-forward' },
  ];
  await writeCsv(join(directory, 'routes.txt'), ['route_id', 'route_short_name', 'route_type'], routeRows);
  await writeCsv(join(directory, 'trips.txt'), ['route_id', 'service_id', 'trip_id', 'trip_headsign', 'direction_id'], tripRows);
  await writeCsv(join(directory, 'stops.txt'), ['stop_id', 'stop_name', 'stop_lat', 'stop_lon'], [
    { stop_id: 'P1', stop_name: 'Station A', stop_lat: '-23.5', stop_lon: '-46.6' },
    { stop_id: 'P2', stop_name: 'Station B', stop_lat: '-23.51', stop_lon: '-46.61' },
    { stop_id: 'B1', stop_name: 'Bus stop 1', stop_lat: '-23.5', stop_lon: '-46.6' },
    { stop_id: 'B2', stop_name: 'Bus stop 2', stop_lat: '-23.52', stop_lon: '-46.62' },
  ]);
  await writeCsv(join(directory, 'stop_times.txt'), ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence'], stopTimeRows);
  await writeCsv(join(directory, 'calendar.txt'), ['service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date'], calendarRows);
  await writeCsv(join(directory, 'calendar_dates.txt'), ['service_id', 'date', 'exception_type'], []);
  await writeCsv(join(directory, 'frequencies.txt'), ['trip_id', 'start_time', 'end_time', 'headway_secs'], [
    { trip_id: 'rail-forward', start_time: '08:00:00', end_time: '09:00:00', headway_secs: '600' },
    { trip_id: 'bus-trip', start_time: '08:00:00', end_time: '09:00:00', headway_secs: '600' },
  ]);
  await writeCsv(join(directory, 'fare_rules.txt'), ['fare_id', 'route_id'], [
    { fare_id: 'rail-fare', route_id: 'rail-public' },
    { fare_id: 'bus-fare', route_id: 'bus-route' },
  ]);
  await writeCsv(join(directory, 'transfers.txt'), ['from_stop_id', 'to_stop_id', 'transfer_type', 'min_transfer_time', 'from_trip_id'], transferRows);
  await writeFile(join(directory, 'pathways.txt'), 'pathway_id,from_stop_id,to_stop_id,pathway_mode,is_bidirectional,traversal_time\npublic-entrance,P1,entrance,1,1,45\n');
  await writeFile(join(directory, 'levels.txt'), 'level_id,level_index,level_name\nlevel-1,1,Platform\n');
}

async function writeShapeTables(directory: string): Promise<void> {
  const trips = await readCsv(join(directory, 'trips.txt'));
  await writeCsv(join(directory, 'trips.txt'), [...trips.headers, 'shape_id'], trips.rows.map((trip) => ({
    ...trip,
    shape_id: trip['trip_id'] === 'rail-forward'
      ? 'rail-curve-forward'
      : trip['trip_id'] === 'rail-reverse'
        ? 'rail-curve-reverse'
        : 'bus-shape',
  })));
  await writeCsv(join(directory, 'shapes.txt'), ['shape_id', 'shape_pt_lat', 'shape_pt_lon', 'shape_pt_sequence'], [
    { shape_id: 'rail-curve-forward', shape_pt_lat: '-23.5', shape_pt_lon: '-46.6', shape_pt_sequence: '1' },
    { shape_id: 'rail-curve-forward', shape_pt_lat: '-23.505', shape_pt_lon: '-46.605', shape_pt_sequence: '2' },
    { shape_id: 'rail-curve-forward', shape_pt_lat: '-23.51', shape_pt_lon: '-46.61', shape_pt_sequence: '3' },
    { shape_id: 'rail-curve-reverse', shape_pt_lat: '-23.51', shape_pt_lon: '-46.61', shape_pt_sequence: '1' },
    { shape_id: 'rail-curve-reverse', shape_pt_lat: '-23.5', shape_pt_lon: '-46.6', shape_pt_sequence: '2' },
    { shape_id: 'bus-shape', shape_pt_lat: '-23.52', shape_pt_lon: '-46.62', shape_pt_sequence: '1' },
    { shape_id: 'bus-shape', shape_pt_lat: '-23.53', shape_pt_lon: '-46.63', shape_pt_sequence: '2' },
  ]);
}

async function writePreferredFeed(
  directory: string,
  patterns: readonly (readonly string[])[],
  options: { generatedAt?: string } = {},
): Promise<void> {
  await mkdir(directory, { recursive: true });
  const routeRows = [{ route_id: 'rail:L1', route_short_name: 'L1', route_long_name: 'Line 1', route_type: '1' }];
  const stopRows = [
    { stop_id: 'rail:L1:A', stop_name: 'Station A', stop_lat: '-23.5', stop_lon: '-46.6' },
    { stop_id: 'rail:L1:B', stop_name: 'Station B', stop_lat: '-23.51', stop_lon: '-46.61' },
  ];
  const tripRows: CsvRow[] = [];
  const stopTimeRows: CsvRow[] = [];
  const calendarRows: CsvRow[] = [];
  for (let patternIndex = 0; patternIndex < patterns.length; patternIndex += 1) {
    for (const weekday of WEEKDAYS) {
      const serviceId = `rail:L1:${weekday}`;
      const tripId = `preferred-${patternIndex}-${weekday}`;
      tripRows.push({ route_id: 'rail:L1', service_id: serviceId, trip_id: tripId, trip_headsign: patterns[patternIndex][patterns[patternIndex].length - 1] });
      for (const [sequenceIndex, stationCode] of patterns[patternIndex].entries()) {
        stopTimeRows.push({
          trip_id: tripId,
          arrival_time: `08:${String(sequenceIndex * 5).padStart(2, '0')}:00`,
          departure_time: `08:${String(sequenceIndex * 5).padStart(2, '0')}:00`,
          stop_id: `rail:L1:${stationCode}`,
          stop_sequence: String(sequenceIndex + 1),
        });
      }
      calendarRows.push({
        service_id: serviceId,
        ...Object.fromEntries(WEEKDAYS.map((day) => [day, day === weekday ? '1' : '0'])),
        start_date: '20261012',
        end_date: '20261018',
      });
    }
  }
  await writeCsv(join(directory, 'routes.txt'), ['route_id', 'route_short_name', 'route_long_name', 'route_type'], routeRows);
  await writeCsv(join(directory, 'stops.txt'), ['stop_id', 'stop_name', 'stop_lat', 'stop_lon'], stopRows);
  await writeCsv(join(directory, 'trips.txt'), ['route_id', 'service_id', 'trip_id', 'trip_headsign'], tripRows);
  await writeCsv(join(directory, 'stop_times.txt'), ['trip_id', 'arrival_time', 'departure_time', 'stop_id', 'stop_sequence'], stopTimeRows);
  await writeCsv(join(directory, 'calendar.txt'), ['service_id', ...WEEKDAYS, 'start_date', 'end_date'], calendarRows);
  await writeCsv(join(directory, 'calendar_dates.txt'), ['service_id', 'date', 'exception_type'], []);
  await writeFile(join(directory, 'routing_metadata.json'), `${JSON.stringify({
    version: 1,
    generatedAt: options.generatedAt ?? '2026-10-16T11:00:00.000Z',
    lineWindows: [{ lineCode: 'L1', serviceDateStart: SERVICE_START, validThrough: SERVICE_END, patterns }],
  }, null, 2)}\n`);
}

async function makeTempDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'metro-routing-test-'));
  temporaryDirectories.push(directory);
  return directory;
}
