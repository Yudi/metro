import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { readCsv, readCsvIfPresent, type CsvRow, type CsvTable } from './csv';
import { activeDatesForService, daysBetween } from './gtfs-calendar';
import { routeLineCode, railStationCode, patternKey, sameSet, uniqueBy, asRecord, asArray, asText, asId, validIsoDate } from './gtfs-rail-patterns';

export interface PreferredFeed {
  readonly tripsByPattern: Map<string, CsvRow[]>;
  readonly trips: CsvTable;
  readonly lineWindows: Map<string, LineWindow>;
  readonly privatePatternDates: Map<string, Set<string>>;
}

interface PreferredTables {
  readonly routes: CsvTable;
  readonly trips: CsvTable;
  readonly stops: CsvTable;
  readonly stopTimes: CsvTable;
  readonly calendars: CsvTable | null;
  readonly calendarDates: CsvTable | null;
  readonly lineWindows: Map<string, LineWindow>;

}

interface LineWindow {
  readonly lineCode: string;
  readonly serviceDateStart: string;
  readonly validThrough: string;
  readonly patterns: readonly string[][];
}

export async function loadPreferredFeed(
  directory: string,
  now: Date,
  maxAgeHours: number,
): Promise<PreferredFeed> {
  const metadata = JSON.parse(await readFile(resolve(directory, 'routing_metadata.json'), 'utf8')) as unknown;
  const metadataObject = asRecord(metadata, 'routing metadata');
  const generatedAt = Date.parse(asText(metadataObject['generatedAt'], 'generatedAt'));
  if (!Number.isFinite(generatedAt) || generatedAt > now.getTime() + 5 * 60_000) {
    throw new Error('preferred rail feed has an invalid generatedAt timestamp');
  }
  if ((now.getTime() - generatedAt) / 3_600_000 > maxAgeHours) {
    throw new Error(`preferred rail feed is older than ${maxAgeHours} hours`);
  }
  const lineWindows = new Map<string, LineWindow>();
  for (const value of asArray(metadataObject['lineWindows'], 'lineWindows')) {
    const item = asRecord(value, 'line window');
    const lineCode = asId(item['lineCode'], 'lineCode');
    const serviceDateStart = asText(item['serviceDateStart'], 'serviceDateStart');
    const validThrough = asText(item['validThrough'], 'validThrough');
    if (!validIsoDate(serviceDateStart) || !validIsoDate(validThrough) || validThrough < serviceDateStart) {
      throw new Error(`invalid preferred service window for ${lineCode}`);
    }
    if (daysBetween(serviceDateStart, validThrough) > 6) {
      throw new Error(`preferred service window for ${lineCode} exceeds one week`);
    }
    const today = saoPauloDate(now);
    if (serviceDateStart > today || validThrough < today) {
      throw new Error(`preferred schedule for ${lineCode} is outside its service week`);
    }
    const patterns = asArray(item['patterns'], `patterns for ${lineCode}`).map((pattern) =>
      asArray(pattern, 'station pattern').map((stationCode) => asId(stationCode, 'stationCode')),
    );
    lineWindows.set(lineCode, { lineCode, serviceDateStart, validThrough, patterns });
  }
  const tables = await Promise.all([
    readCsv(resolve(directory, 'routes.txt')),
    readCsv(resolve(directory, 'trips.txt')),
    readCsv(resolve(directory, 'stops.txt')),
    readCsv(resolve(directory, 'stop_times.txt')),
    readCsvIfPresent(resolve(directory, 'calendar.txt')),
    readCsvIfPresent(resolve(directory, 'calendar_dates.txt')),
  ]);
  const preferred: PreferredTables = {
    routes: tables[0],
    trips: tables[1],
    stops: tables[2],
    stopTimes: tables[3],
    calendars: tables[4],
    calendarDates: tables[5],
    lineWindows,
  };

  const preferredRoutes = uniqueBy(preferred.routes.rows, 'route_id', 'preferred route_id');
  const preferredStops = uniqueBy(preferred.stops.rows, 'stop_id', 'preferred stop_id');
  const preferredTrips = uniqueBy(preferred.trips.rows, 'trip_id', 'preferred trip_id');
  for (const trip of preferredTrips.values()) {
    if (!preferredRoutes.has(trip['route_id'])) {
      throw new Error(`preferred trip ${trip['trip_id']} references an unknown route`);
    }
  }
  for (const stopTime of preferred.stopTimes.rows) {
    if (!preferredTrips.has(stopTime['trip_id']) || !preferredStops.has(stopTime['stop_id'])) {
      throw new Error('preferred stop_times contains an unknown trip or stop');
    }
  }
  const { privatePatternDates, tripsByPattern } = buildPreferredPatterns(preferred, preferredTrips);
  for (const [lineCode, window] of lineWindows) {
    const expected = new Set(window.patterns.map((pattern) => JSON.stringify(pattern)));
    const actual = new Set(
      [...privatePatternDates.keys()]
        .filter((key) => key.startsWith(`${lineCode}\u0000`))
        .map((key) => key.slice(lineCode.length + 1)),
    );
    if (!sameSet(expected, actual)) {
      throw new Error(`preferred GTFS patterns do not match routing metadata for ${lineCode}`);
    }
  }
  return { lineWindows, privatePatternDates, tripsByPattern, trips: preferred.trips };
}

function buildPreferredPatterns(
  preferred: PreferredTables,
  tripsById: Map<string, CsvRow>,
) {
  const stopsByTrip = new Map<string, Array<{ stationCode: string; sequence: number }>>();
  for (const row of preferred.stopTimes.rows) {
    const trip = tripsById.get(row['trip_id']);
    const lineCode = routeLineCode(trip?.['route_id'] ?? '');
    const stationCode = railStationCode(row['stop_id'], lineCode);
    if (!lineCode || !stationCode) continue;
    const sequence = Number(row['stop_sequence']);
    if (!Number.isSafeInteger(sequence) || sequence < 1) throw new Error(`invalid preferred stop sequence for ${row['trip_id']}`);
    const stops = stopsByTrip.get(row['trip_id']) ?? [];
    stops.push({ stationCode, sequence });
    stopsByTrip.set(row['trip_id'], stops);
  }
  const tripsByPattern = new Map<string, CsvRow[]>();
  const result = new Map<string, Set<string>>();
  const activeDateCache = new Map<string, Set<string>>();
  for (const [tripId, trip] of tripsById) {
    const lineCode = routeLineCode(trip['route_id']);
    if (!lineCode) continue;
    const window = preferred.lineWindows.get(lineCode);
    if (!window) continue;
    const stops = stopsByTrip.get(tripId) ?? [];
    stops.sort((left, right) => left.sequence - right.sequence);
    const codes = stops.map((stop) => stop.stationCode);
    if (codes.length < 2) continue;
    const key = patternKey(lineCode, codes);
    const matching = tripsByPattern.get(key) ?? [];
    matching.push(trip);
    tripsByPattern.set(key, matching);
    const serviceId = trip['service_id'];
    let activeDates = activeDateCache.get(serviceId);
    if (!activeDates) {
      activeDates = activeDatesForService(serviceId, preferred.calendars, preferred.calendarDates);
      activeDateCache.set(serviceId, activeDates);
    }
    const patternDates = result.get(key) ?? new Set<string>();
    for (const date of activeDates) {
      if (date >= window.serviceDateStart && date <= window.validThrough) patternDates.add(date);
    }
    if (patternDates.size > 0) result.set(key, patternDates);
  }
  return { privatePatternDates: result, tripsByPattern };
}

function saoPauloDate(value: Date): string {
  return formatDateInZone(value, 'America/Sao_Paulo');
}

function formatDateInZone(value: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value);
  const fields = new Map(parts.map((part) => [part.type, part.value]));
  return `${fields.get('year')}-${fields.get('month')}-${fields.get('day')}`;
}
