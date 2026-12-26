import { cp, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { filterCsv, forEachCsvRow, readCsv, readCsvIfPresent, writeCsv, type CsvRow, type CsvTable } from './csv';
import { buildMotisTransferRules, type TransferFeedInput, type VerifiedRailReplacement } from './transfer-rules';
import { activeDatesForService, planServiceClones } from './gtfs-calendar';
import { normalizeMotisFrequencies } from './motis-frequencies';
import { patternKey, groupBy, sameSet, pathExists, uniqueBy, asRecord, asArray, asText, asId, validIsoDate } from './gtfs-rail-patterns';
import { loadPreferredFeed, type PreferredFeed } from './gtfs-preferred-calendar';
import { attachPublicRailShapes, type PublicShapeCandidate, type ShapeAugmentationResult } from './gtfs-rail-shapes';

export const DEFAULT_MAX_PREFERRED_AGE_HOURS = 168;

export interface PublicFeedInput {
  readonly feedId: string;
  readonly directory: string;
  readonly motisTag?: string;
}

export interface CoverageDirection {
  readonly directionId: string | null;
  readonly stationCodes: readonly string[];
  readonly complete: boolean;
}

export interface CoveragePublicRoute {
  readonly feedId: string;
  readonly routeId: string;
  readonly directions: readonly CoverageDirection[];
}

export interface CoverageRoute {
  readonly lineCode: string;
  readonly publicRoutes: readonly CoveragePublicRoute[];
}

export interface CoverageStation {
  readonly lineCode: string;
  readonly stationCode: string;
  readonly publicStopIds: Readonly<Record<string, readonly string[]>>;
}

export interface CoverageMapping {
  readonly version: 1;
  readonly reviewedAt: string;
  readonly routes: readonly CoverageRoute[];
  readonly stations: readonly CoverageStation[];
}

export interface PrepareOptions {
  readonly publicFeeds: readonly PublicFeedInput[];
  readonly preferredRailDirectory?: string;
  readonly mapping?: CoverageMapping;
  readonly outputDirectory: string;
  readonly now: Date;
  readonly maxPreferredAgeHours: number;
}

interface CoverageChange {
  readonly feedId: string;
  readonly routeId: string;
  readonly directionId: string | null;
  readonly status: string;
  readonly replacedTripCount?: number;
  readonly coveredDateCount?: number;
}

interface PreparedFeedResult {
  readonly changes: CoverageChange[];
  readonly shapeCandidates: PublicShapeCandidate[];
  readonly removedTripIds: Set<string>;
  readonly removedRouteIds: Set<string>;
  readonly replacements: VerifiedRailReplacement[];
}

export function validateCoverageMapping(value: unknown): CoverageMapping {
  const object = asRecord(value, 'coverage mapping');
  if (object['version'] !== 1) throw new Error('coverage mapping version must be 1');
  const reviewedAt = asText(object['reviewedAt'], 'reviewedAt');
  if (!validIsoDate(reviewedAt)) throw new Error('reviewedAt must be a valid YYYY-MM-DD date');
  const routes = asArray(object['routes'], 'routes').map((entry) => {
    const route = asRecord(entry, 'route mapping');
    const lineCode = asId(route['lineCode'], 'lineCode');
    const publicRoutes = asArray(route['publicRoutes'], 'publicRoutes').map((routeEntry) => {
      const publicRoute = asRecord(routeEntry, 'public route mapping');
      const directions = asArray(publicRoute['directions'] ?? [], 'directions').map((directionEntry) => {
        const direction = asRecord(directionEntry, 'direction coverage');
        const directionIdValue = direction['directionId'];
        const directionId = directionIdValue === null
          ? null
          : typeof directionIdValue === 'number' && Number.isSafeInteger(directionIdValue)
            ? String(directionIdValue)
            : asText(directionIdValue, 'directionId');
        if (typeof direction['complete'] !== 'boolean') {
          throw new Error('direction coverage needs an explicit complete boolean');
        }
        const stationCodes = asArray(direction['stationCodes'] ?? [], 'stationCodes').map((code) =>
          asId(code, 'stationCode'),
        );
        if (direction['complete'] && stationCodes.length < 2) {
          throw new Error('complete direction coverage needs at least two station codes');
        }
        return { directionId, stationCodes, complete: direction['complete'] };
      });
      return {
        feedId: asFeedId(publicRoute['feedId']),
        routeId: asText(publicRoute['routeId'], 'public routeId'),
        directions,
      };
    });
    return { lineCode, publicRoutes };
  });
  const stations = asArray(object['stations'], 'stations').map((entry) => {
    const station = asRecord(entry, 'station mapping');
    const rawPublicStopIds = asRecord(station['publicStopIds'], 'publicStopIds');
    const publicStopIds = Object.fromEntries(
      Object.entries(rawPublicStopIds).map(([feedId, values]) => [
        asFeedId(feedId),
        asArray(values, `publicStopIds.${feedId}`).map((stopId) => asText(stopId, 'public stop ID')),
      ]),
    );
    return {
      lineCode: asId(station['lineCode'], 'lineCode'),
      stationCode: asId(station['stationCode'], 'stationCode'),
      publicStopIds,
    };
  });
  return { version: 1, reviewedAt, routes, stations };
}

export async function prepareRoutingFeeds(options: PrepareOptions): Promise<{
  manifest: Record<string, unknown> & { generatedAt: string; preferredValidThrough?: string };
  coverageChanges: CoverageChange[];
}> {
  assertPositiveInteger(options.maxPreferredAgeHours, 'maxPreferredAgeHours');
  if (options.publicFeeds.length === 0) throw new Error('at least one --public feed is required');
  if (Boolean(options.preferredRailDirectory) !== Boolean(options.mapping)) {
    throw new Error('--preferred-rail and --mapping must be supplied together');
  }
  const feedIds = options.publicFeeds.map((feed) => asFeedId(feed.feedId));
  if (new Set(feedIds).size !== feedIds.length) throw new Error('public feed IDs must be unique');
  if (feedIds.includes('preferred')) throw new Error('public feed ID preferred is reserved');
  const tagSet = new Set<string>();
  for (const feed of options.publicFeeds) {
    const motisTag = feed.motisTag ?? feed.feedId;
    validateMotisTag(motisTag);
    if (tagSet.has(motisTag)) throw new Error(`MOTIS tags must be unique: ${motisTag}`);
    tagSet.add(motisTag);
  }
  if (options.preferredRailDirectory && tagSet.has('preferred')) {
    throw new Error('public feed MOTIS tag preferred is reserved for the rail feed');
  }
  const outputDirectory = resolve(options.outputDirectory);
  if (await pathExists(outputDirectory)) throw new Error(`output directory already exists: ${outputDirectory}`);

  const preferred = options.preferredRailDirectory && options.mapping
    ? await loadPreferredFeed(resolve(options.preferredRailDirectory), options.now, options.maxPreferredAgeHours)
    : undefined;
  await mkdir(dirname(outputDirectory), { recursive: true });
  const stagingDirectory = await mkdtemp(resolve(dirname(outputDirectory), `.${basename(outputDirectory)}.tmp-`));
  try {
    const allChanges: CoverageChange[] = [];
    const shapeCandidates: PublicShapeCandidate[] = [];
    const feedManifests: Array<{ feedId: string; motisTag: string; directory: string }> = [];
    const transferInputs: TransferFeedInput[] = [];
    const replacementsByFeed = new Map<string, readonly VerifiedRailReplacement[]>();
    await mkdir(resolve(stagingDirectory, 'feeds'), { recursive: true });
    for (const input of options.publicFeeds) {
      const feedId = asFeedId(input.feedId);
      const motisTag = input.motisTag ?? feedId;
      const sourceDirectory = resolve(input.directory);
      const destination = resolve(stagingDirectory, 'feeds', feedId);
      await cp(sourceDirectory, destination, { recursive: true, errorOnExist: true });
      if (preferred && options.mapping) {
        const result = await prepareOnePublicFeed({
          feedId,
          sourceDirectory,
          destinationDirectory: destination,
          preferred,
          mapping: options.mapping,
        });
        allChanges.push(...result.changes);
        shapeCandidates.push(...result.shapeCandidates);
        replacementsByFeed.set(feedId, result.replacements);
      }
      transferInputs.push({ feedId, motisTag, directory: sourceDirectory, preparedDirectory: destination });
      feedManifests.push({ feedId, motisTag, directory: `feeds/${feedId}` });
    }

    let shapeAugmentation: ShapeAugmentationResult | undefined;
    if (preferred && options.preferredRailDirectory) {
      const preferredOutput = resolve(stagingDirectory, 'feeds', 'preferred');
      await copyGtfsDirectory(resolve(options.preferredRailDirectory), preferredOutput);
      shapeAugmentation = await attachPublicRailShapes(preferredOutput, shapeCandidates, preferred);
      transferInputs.push({
        feedId: 'preferred',
        motisTag: 'preferred',
        directory: resolve(options.preferredRailDirectory),
        preparedDirectory: preferredOutput,
      });
      feedManifests.push({ feedId: 'preferred', motisTag: 'preferred', directory: 'feeds/preferred' });
    }

    const transferRules = await buildMotisTransferRules(
      transferInputs,
      options.mapping,
      replacementsByFeed,
    );
    await writeFile(
      resolve(stagingDirectory, 'transfer-rules.json'),
      `${JSON.stringify(transferRules.payload, null, 2)}\n`,
      'utf8',
    );

    const frequencyCompatibility: Record<string, number> = {};
    for (const feed of feedManifests) {
      frequencyCompatibility[feed.feedId] = await normalizeMotisFrequencies(
        resolve(stagingDirectory, feed.directory),
      );
    }
    const manifest = {
      version: 1,
      generatedAt: options.now.toISOString(),
      ...(preferred ? { preferredValidThrough: [...preferred.lineWindows.values()].map((window) => window.validThrough).sort()[0] } : {}),
      ...(options.mapping ? { coverageReviewedAt: options.mapping.reviewedAt } : {}),
      feeds: feedManifests,
      motisInputVersion: 'official-inputs-v1',
      frequencyCompatibility,
      replacements: allChanges,
      ...(shapeAugmentation ? { shapeAugmentation } : {}),
      transferRuleStats: transferRules.stats,
    };
    await writeFile(resolve(stagingDirectory, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
    await rename(stagingDirectory, outputDirectory);
    return { manifest, coverageChanges: allChanges };
  } catch (error) {
    await rm(stagingDirectory, { recursive: true, force: true });
    throw error;
  }
}

async function prepareOnePublicFeed(args: {
  feedId: string;
  sourceDirectory: string;
  destinationDirectory: string;
  preferred: PreferredFeed;
  mapping: CoverageMapping;
}): Promise<PreparedFeedResult> {
  const { feedId, sourceDirectory, destinationDirectory, preferred, mapping } = args;
  const routes = await readCsv(resolve(sourceDirectory, 'routes.txt'));
  const trips = await readCsv(resolve(sourceDirectory, 'trips.txt'));
  const stops = await readCsv(resolve(sourceDirectory, 'stops.txt'));
  const publicStopIds = new Set(stops.rows.map((row) => row['stop_id']));
  const calendars = await readCsvIfPresent(resolve(sourceDirectory, 'calendar.txt'));
  const calendarDates = await readCsvIfPresent(resolve(sourceDirectory, 'calendar_dates.txt'));
  const routeById = uniqueBy(routes.rows, 'route_id', 'route_id');
  const tripById = uniqueBy(trips.rows, 'trip_id', 'trip_id');
  const requestedCoverage = mapping.routes.flatMap((route) =>
    route.publicRoutes.filter((candidate) => candidate.feedId === feedId),
  );
  const routeCoverage = new Map<string, CoveragePublicRoute>();
  for (const coverage of requestedCoverage) {
    const key = coverage.routeId;
    if (routeCoverage.has(key)) throw new Error(`duplicate public route coverage for ${feedId}/${key}`);
    routeCoverage.set(key, coverage);
  }

  const coveredRouteIds = new Set(routeCoverage.keys());
  const publicTripRows = trips.rows.filter((trip) => coveredRouteIds.has(trip['route_id']));
  const targetTripIds = new Set(publicTripRows.map((trip) => trip['trip_id']));
  const stopSequenceByTrip = new Map<string, Array<{ stopId: string; sequence: number }>>();
  const stopTimesPath = resolve(sourceDirectory, 'stop_times.txt');
  await forEachCsvRow(stopTimesPath, () => undefined, (row) => {
    const tripId = row['trip_id'];
    if (!tripId || !targetTripIds.has(tripId)) return;
    const sequence = Number(row['stop_sequence']);
    if (!Number.isSafeInteger(sequence) || sequence < 0) {
      throw new Error(`invalid stop_sequence for public trip ${tripId}`);
    }
    const stopsForTrip = stopSequenceByTrip.get(tripId) ?? [];
    stopsForTrip.push({ stopId: row['stop_id'], sequence });
    stopSequenceByTrip.set(tripId, stopsForTrip);
  });
  for (const stopsForTrip of stopSequenceByTrip.values()) {
    stopsForTrip.sort((left, right) => left.sequence - right.sequence || left.stopId.localeCompare(right.stopId));
  }

  const preferredPatterns = preferred.privatePatternDates;
  const changes: CoverageChange[] = [];
  const shapeCandidates: PublicShapeCandidate[] = [];
  const tripCoverageById = new Map<string, { dates: Set<string>; lineCode: string }>();
  const publicActiveDatesCache = new Map<string, Set<string>>();
  const replacements: VerifiedRailReplacement[] = [];
  const tripsByRoute = groupBy(publicTripRows, (trip) => trip['route_id']);

  for (const [routeId, coverage] of routeCoverage) {
    const route = routeById.get(routeId);
    if (!route) {
      changes.push({ feedId, routeId, directionId: null, status: 'public route not found' });
      continue;
    }
    const routeType = Number(route['route_type']);
    if (routeType !== 1 && routeType !== 2) {
      changes.push({ feedId, routeId, directionId: null, status: 'kept: mapped route is not rail' });
      continue;
    }
    const routeTrips = tripsByRoute.get(routeId) ?? [];
    const tripsByDirection = groupBy(routeTrips, (trip) => normalizedDirectionId(trip['direction_id']) ?? '');
    const coverageByDirection = groupBy(coverage.directions, (direction) => direction.directionId ?? '');
    const lineCode = coverageLineCode(mapping, routeId, feedId);
    for (const [directionKey, directionTrips] of tripsByDirection) {
      const directionId = directionKey || null;
      const configuredDirections = coverageByDirection.get(directionKey) ?? [];
      const completeDirections = configuredDirections.filter((direction) => direction.complete);
      if (completeDirections.length === 0 || configuredDirections.some((direction) => !direction.complete)) {
        changes.push({ feedId, routeId, directionId, status: 'kept: direction not reviewed complete' });
        continue;
      }
      const actualPatterns = new Map<string, { stationCodes: string[]; tripIds: string[] }>();
      let patternMappingFailed = false;
      const stationIndex = buildStationAliasIndex(mapping, feedId, lineCode);
      for (const trip of directionTrips) {
        const tripId = trip['trip_id'];
        const orderedStops = stopSequenceByTrip.get(tripId) ?? [];
        if (orderedStops.length < 2) {
          patternMappingFailed = true;
          continue;
        }
        if (orderedStops.some((stop) => !publicStopIds.has(stop.stopId))) {
          patternMappingFailed = true;
          continue;
        }
        const stationCodes = orderedStops.map((stop) => stationIndex.get(stop.stopId));
        if (stationCodes.some((code) => code === undefined)) {
          patternMappingFailed = true;
          continue;
        }
        const codes = stationCodes as string[];
        const key = JSON.stringify(codes);
        const pattern = actualPatterns.get(key) ?? { stationCodes: codes, tripIds: [] };
        pattern.tripIds.push(tripId);
        actualPatterns.set(key, pattern);
      }
      const expectedPatterns = new Set(
        completeDirections.map((direction) => JSON.stringify(direction.stationCodes)),
      );
      const foundPatterns = new Set(actualPatterns.keys());
      if (
        patternMappingFailed ||
        !sameSet(expectedPatterns, foundPatterns)
      ) {
        changes.push({ feedId, routeId, directionId, status: 'kept: public stop patterns do not exactly match reviewed coverage' });
        continue;
      }

      let directionTripCount = 0;
      let directionDateCount = 0;
      for (const pattern of actualPatterns.values()) {
        const privateDates = preferredPatterns.get(patternKey(lineCode, pattern.stationCodes));
        if (!privateDates || privateDates.size === 0) {
          continue;
        }
        const patternShapeIds = new Set<string>();
        let hasMissingShape = false;
        let patternHasReplacements = false;
        for (const tripId of pattern.tripIds) {
          const trip = tripById.get(tripId);
          if (!trip) continue;
          const serviceId = trip['service_id'];
          let publicDates = publicActiveDatesCache.get(serviceId);
          if (!publicDates) {
            publicDates = activeDatesForService(serviceId, calendars, calendarDates);
            publicActiveDatesCache.set(serviceId, publicDates);
          }
          const replacedDates = new Set([...privateDates].filter((date) => publicDates.has(date)));
          if (replacedDates.size === 0) continue;
          patternHasReplacements = true;
          tripCoverageById.set(tripId, {
            dates: replacedDates,
            lineCode,
          });
          const shapeId = trip['shape_id']?.trim();
          if (shapeId) patternShapeIds.add(shapeId);
          else hasMissingShape = true;
          directionTripCount += 1;
          directionDateCount += replacedDates.size;
        }
        if (patternHasReplacements) {
          replacements.push({ routeId, lineCode, stationCodes: pattern.stationCodes });
          shapeCandidates.push({
            feedId,
            sourceDirectory,
            lineCode,
            stationCodes: pattern.stationCodes,
            shapeIds: [...patternShapeIds],
            hasMissingShape,
          });
        }
      }
      changes.push({
        feedId,
        routeId,
        directionId,
        status: directionTripCount > 0 ? 'replaced on preferred-feed dates' : 'kept: no overlapping covered dates',
        ...(directionTripCount > 0 ? { replacedTripCount: directionTripCount, coveredDateCount: directionDateCount } : {}),
      });
    }
  }

  const serviceEdits = planServiceClones(tripById, tripCoverageById, calendars, calendarDates);
  const updatedTrips = trips.rows.flatMap((trip) => {
    const edit = serviceEdits.tripEdits.get(trip['trip_id']);
    if (!edit) return [trip];
    if (edit.remove) return [];
    return [{ ...trip, service_id: edit.serviceId }];
  });
  const remainingRouteIds = new Set(updatedTrips.map((trip) => trip['route_id']));
  const initialTripCountByRoute = new Map<string, number>();
  for (const trip of trips.rows) {
    initialTripCountByRoute.set(trip['route_id'], (initialTripCountByRoute.get(trip['route_id']) ?? 0) + 1);
  }
  const removedRouteIds = new Set(
    [...routeById.keys()].filter((routeId) =>
      coveredRouteIds.has(routeId) &&
      (initialTripCountByRoute.get(routeId) ?? 0) > 0 &&
      !remainingRouteIds.has(routeId),
    ),
  );
  const removedTripIds = new Set(
    [...tripCoverageById.keys()].filter((tripId) => serviceEdits.tripEdits.get(tripId)?.remove === true),
  );

  if (tripCoverageById.size > 0) {
    await writeCsv(resolve(destinationDirectory, 'trips.txt'), trips.headers, updatedTrips);
    await filterCsv(stopTimesPath, resolve(destinationDirectory, 'stop_times.txt'), (row) => !removedTripIds.has(row['trip_id']));
    await rewriteOptionalTable(sourceDirectory, destinationDirectory, 'frequencies.txt', (table) =>
      table.rows.filter((row) => !removedTripIds.has(row['trip_id'])),
    );
    await rewriteOptionalTable(sourceDirectory, destinationDirectory, 'calendar.txt', () =>
      serviceEdits.calendarRows.filter((row) => serviceEdits.usedServiceIds.has(row['service_id'])),
      serviceEdits.calendarHeaders,
    );
    await rewriteOptionalTable(sourceDirectory, destinationDirectory, 'calendar_dates.txt', () =>
      serviceEdits.calendarDateRows.filter((row) => serviceEdits.usedServiceIds.has(row['service_id'])),
      serviceEdits.calendarDateHeaders,
    );
  }
  if (removedRouteIds.size > 0) {
    await writeCsv(resolve(destinationDirectory, 'routes.txt'), routes.headers, routes.rows.filter((row) => !removedRouteIds.has(row['route_id'])));
    await rewriteOptionalTable(sourceDirectory, destinationDirectory, 'fare_rules.txt', (table) =>
      table.rows.filter((row) => !removedRouteIds.has(row['route_id'])),
    );
  }
  if (removedRouteIds.size > 0 || removedTripIds.size > 0) {
    await rewriteOptionalTable(sourceDirectory, destinationDirectory, 'transfers.txt', (table) =>
      table.rows.filter((row) =>
        !removedRouteIds.has(row['from_route_id']) &&
        !removedRouteIds.has(row['to_route_id']) &&
        !removedTripIds.has(row['from_trip_id']) &&
        !removedTripIds.has(row['to_trip_id']),
      ),
    );
  }

  // Stops and all pathway/level/entrance files are copied unchanged. No station
  // merge or transfer edge is inferred from coordinates or display names.
  return { changes, shapeCandidates, removedTripIds, removedRouteIds, replacements };
}

function buildStationAliasIndex(mapping: CoverageMapping, feedId: string, lineCode: string): Map<string, string> {
  const index = new Map<string, string>();
  const ambiguous = new Set<string>();
  for (const station of mapping.stations) {
    if (station.lineCode !== lineCode) continue;
    const ids = station.publicStopIds[feedId] ?? [];
    for (const stopId of ids) {
      const existing = index.get(stopId);
      if (existing !== undefined && existing !== station.stationCode) ambiguous.add(stopId);
      else index.set(stopId, station.stationCode);
    }
  }
  for (const stopId of ambiguous) index.delete(stopId);
  return index;
}

function coverageLineCode(mapping: CoverageMapping, routeId: string, feedId: string): string {
  const line = mapping.routes.find((candidate) =>
    candidate.publicRoutes.some((route) => route.feedId === feedId && route.routeId === routeId),
  );
  if (!line) throw new Error(`coverage route ${feedId}/${routeId} has no lineCode`);
  return line.lineCode;
}

function normalizedDirectionId(value: string | undefined): string | null {
  if (value === undefined || value.trim() === '') return null;
  const normalized = value.trim();
  if (!/^-?\d+$/.test(normalized)) throw new Error(`invalid GTFS direction_id ${normalized}`);
  return String(Number(normalized));
}

async function rewriteOptionalTable(
  sourceDirectory: string,
  destinationDirectory: string,
  fileName: string,
  transform: (table: CsvTable) => CsvRow[],
  headersOverride?: string[],
): Promise<void> {
  const source = resolve(sourceDirectory, fileName);
  const table = await readCsvIfPresent(source);
  if (!table && !headersOverride) return;
  const headers = headersOverride ?? table?.headers ?? [];
  const rows = transform(table ?? { headers, rows: [] });
  await writeCsv(resolve(destinationDirectory, fileName), headers, rows);
}

async function copyGtfsDirectory(source: string, destination: string): Promise<void> {
  await mkdir(destination, { recursive: true });
  const entries = await readdir(source, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (entry.name === 'routing_metadata.json') continue;
    await cp(resolve(source, entry.name), resolve(destination, entry.name));
  }
}

function asFeedId(value: unknown): string {
  const result = asText(value, 'feedId');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(result)) throw new Error(`invalid feed ID ${result}`);
  return result;
}

function validateMotisTag(value: string): void {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(value)) {
    throw new Error(`MOTIS dataset tag must use letters, digits, or hyphens without underscores: ${value}`);
  }
}

function assertPositiveInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${label} must be a positive integer`);
}

async function main(args = process.argv.slice(2)): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      public: { type: 'string', multiple: true },
      'motis-tag': { type: 'string', multiple: true },
      'preferred-rail': { type: 'string' },
      mapping: { type: 'string' },
      out: { type: 'string' },
      'max-preferred-age-hours': { type: 'string', default: String(DEFAULT_MAX_PREFERRED_AGE_HOURS) },
      help: { type: 'boolean', default: false },
    },
    strict: true,
    allowPositionals: false,
  });
  if (values.help) {
    printHelp();
    return;
  }
  if (!values.public || !values.out) {
    throw new Error('at least one --public and --out are required');
  }
  if (Boolean(values['preferred-rail']) !== Boolean(values.mapping)) {
    throw new Error('--preferred-rail and --mapping must be supplied together');
  }
  const motisTags = parseMotisTagOverrides(values['motis-tag'] ?? []);
  const publicFeeds = values.public.map((value) => {
    const feed = parsePublicFeedArg(value);
    return { ...feed, motisTag: motisTags.get(feed.feedId) ?? feed.feedId };
  });
  const mapping = values.mapping
    ? validateCoverageMapping(JSON.parse(await readFile(resolve(values.mapping), 'utf8')) as unknown)
    : undefined;
  const maxPreferredAgeHours = Number(values['max-preferred-age-hours']);
  assertPositiveInteger(maxPreferredAgeHours, '--max-preferred-age-hours');
  const result = await prepareRoutingFeeds({
    publicFeeds,
    ...(values['preferred-rail'] ? { preferredRailDirectory: resolve(values['preferred-rail']) } : {}),
    mapping,
    outputDirectory: resolve(values.out),
    now: new Date(),
    maxPreferredAgeHours,
  });
  console.log(JSON.stringify({ output: resolve(values.out), replacements: result.coverageChanges }, null, 2));
}

function parseMotisTagOverrides(values: readonly string[]): Map<string, string> {
  const result = new Map<string, string>();
  for (const value of values) {
    const separator = value.indexOf('=');
    if (separator <= 0 || separator === value.length - 1) {
      throw new Error('--motis-tag must use FEED_ID=TAG');
    }
    const feedId = asFeedId(value.slice(0, separator));
    const tag = value.slice(separator + 1);
    validateMotisTag(tag);
    if (result.has(feedId)) throw new Error(`duplicate MOTIS tag override for ${feedId}`);
    result.set(feedId, tag);
  }
  return result;
}

function parsePublicFeedArg(value: string): PublicFeedInput {
  const separator = value.indexOf('=');
  if (separator <= 0 || separator === value.length - 1) {
    throw new Error('--public must use FEED_ID=DIRECTORY');
  }
  return { feedId: asFeedId(value.slice(0, separator)), directory: value.slice(separator + 1) };
}

function printHelp(): void {
  console.log(`Usage: bun tools/routing/prepare-gtfs.ts --public FEED_ID=DIR [--public FEED_ID=DIR ...] --out NEW_DIR [--preferred-rail DIR --mapping FILE]

Each public feed remains a separate GTFS directory in the output. This keeps
its identifiers and all unknown/optional GTFS files intact. Rail trips are
removed only for complete, reviewed route-direction patterns on dates where
the preferred feed actually has service. Bus trips are never selected by the
rail coverage mapping.

Without --preferred-rail and --mapping, public feeds are copied unchanged and
transfer-rules.json is still generated. By default each feed ID is also its
MOTIS tag; override with --motis-tag FEED_ID=TAG (tags cannot contain _).

Options:
  --max-preferred-age-hours N   Maximum age of the preferred export; default ${DEFAULT_MAX_PREFERRED_AGE_HOURS}
  --help                        Show this help`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'GTFS preparation failed');
    process.exitCode = 1;
  });
}
