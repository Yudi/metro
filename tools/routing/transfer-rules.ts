import { readCsv, readCsvIfPresent, type CsvRow } from './csv';
import type { CoverageMapping, PublicFeedInput } from './prepare-gtfs';
import type { RoutingTransferRule } from '@metro/shared/routing-contracts';

export type MotisTransferRule = RoutingTransferRule;

export interface TransferRulesResult {
  readonly payload: { version: 1; rules: MotisTransferRule[] };
  readonly stats: {
    sourceRows: number;
    rulesWritten: number;
    aliasesWritten: number;
    interlineRowsSkipped: number;
  };
}

export interface TransferFeedInput extends PublicFeedInput {
  readonly motisTag: string;
  readonly preparedDirectory: string;
}

/** A reviewed pattern with public trips suppressed on preferred-feed dates. */
export interface VerifiedRailReplacement {
  readonly routeId: string;
  readonly lineCode: string;
  readonly stationCodes: readonly string[];
}

interface TransferEndpoint {
  stopId: string;
  routeId?: string;
  tripId?: string;
}

interface TransferEndpointChoice extends TransferEndpoint {
  preferred: boolean;
}

interface TransferAliasContext {
  feed: TransferFeedInput;
  mapping: CoverageMapping;
  tripRoute: ReadonlyMap<string, string>;
  routeIds: ReadonlySet<string>;
  replacements: readonly VerifiedRailReplacement[];
}

export async function buildMotisTransferRules(
  feeds: readonly TransferFeedInput[],
  mapping?: CoverageMapping,
  replacementsByFeed: ReadonlyMap<string, readonly VerifiedRailReplacement[]> = new Map(),
): Promise<TransferRulesResult> {
  const rulesByKey = new Map<string, MotisTransferRule>();
  let sourceRows = 0;
  let aliasesWritten = 0;
  let interlineRowsSkipped = 0;

  for (const feed of feeds) {
    validateTag(feed.motisTag);
    // Replacement removes public route/trip references from the prepared GTFS.
    // Keep source rules available until their preferred-feed aliases are built.
    const transferTable = await readCsvIfPresent(`${feed.directory}/transfers.txt`);
    if (!transferTable) continue;
    const routes = await readCsv(`${feed.preparedDirectory}/routes.txt`);
    const trips = await readCsv(`${feed.preparedDirectory}/trips.txt`);
    const tripRoute = new Map(trips.rows.map((row) => [row['trip_id'], row['route_id']]));
    const routeIds = new Set(routes.rows.map((row) => row['route_id']));

    for (const row of transferTable.rows) {
      sourceRows += 1;
      const parsed = parseTransferRow(row);
      if (!parsed) {
        interlineRowsSkipped += 1;
        continue;
      }
      if (referencesPreparedServices(parsed, routeIds, tripRoute)) {
        addRule(rulesByKey, tagRule(parsed, feed.motisTag));
      }
      const aliases = buildPreferredAliasRules(
        parsed,
        feed,
        mapping,
        tripRoute,
        routeIds,
        replacementsByFeed.get(feed.feedId) ?? [],
      );
      for (const alias of aliases) {
        addRule(rulesByKey, alias);
        aliasesWritten += 1;
      }
    }
  }

  const rules = [...rulesByKey.values()].sort(compareRules);
  return {
    payload: { version: 1, rules },
    stats: { sourceRows, rulesWritten: rules.length, aliasesWritten, interlineRowsSkipped },
  };
}

function referencesPreparedServices(
  rule: MotisTransferRule,
  routeIds: ReadonlySet<string>,
  tripRoute: ReadonlyMap<string, string>,
): boolean {
  return (!rule.fromRouteId || routeIds.has(rule.fromRouteId)) &&
    (!rule.toRouteId || routeIds.has(rule.toRouteId)) &&
    (!rule.fromTripId || tripRoute.has(rule.fromTripId)) &&
    (!rule.toTripId || tripRoute.has(rule.toTripId));
}

function parseTransferRow(row: CsvRow): Omit<MotisTransferRule, 'fromStopId' | 'toStopId'> & {
  fromStopId: string;
  toStopId: string;
} | null {
  const type = Number(row['transfer_type'] ?? '0');
  if (type === 4 || type === 5) return null;
  const fromStopId = row['from_stop_id']?.trim();
  const toStopId = row['to_stop_id']?.trim();
  if (!fromStopId || !toStopId) throw new Error('transfers.txt row has no stop endpoints');

  const rule: MotisTransferRule = {
    fromStopId,
    toStopId,
    type: type === 2 ? 'MINIMUM_TIME' : type === 3 ? 'FORBIDDEN' : type === 0 || type === 1 ? 'ALLOWED' : invalidTransferType(type),
  };
  for (const [column, property] of [
    ['from_route_id', 'fromRouteId'],
    ['to_route_id', 'toRouteId'],
    ['from_trip_id', 'fromTripId'],
    ['to_trip_id', 'toTripId'],
  ] as const) {
    const value = row[column]?.trim();
    if (value) rule[property] = value;
  }
  if (type === 2) {
    const rawMinimumSeconds = row['min_transfer_time']?.trim();
    const minimumSeconds = Number(rawMinimumSeconds);
    if (
      !rawMinimumSeconds ||
      !Number.isSafeInteger(minimumSeconds) ||
      minimumSeconds < 0 ||
      minimumSeconds > 86_400
    ) {
      throw new Error('type-2 transfer needs a valid min_transfer_time from 0 through 86400');
    }
    rule.minimumSeconds = minimumSeconds;
  }
  return rule;
}

function invalidTransferType(type: number): never {
  throw new Error(`unsupported transfer_type ${type}`);
}

function tagRule(rule: MotisTransferRule, tag: string): MotisTransferRule {
  return {
    ...rule,
    fromStopId: tagId(tag, rule.fromStopId),
    toStopId: tagId(tag, rule.toStopId),
    ...(rule.fromRouteId ? { fromRouteId: tagId(tag, rule.fromRouteId) } : {}),
    ...(rule.toRouteId ? { toRouteId: tagId(tag, rule.toRouteId) } : {}),
    ...(rule.fromTripId ? { fromTripId: tagId(tag, rule.fromTripId) } : {}),
    ...(rule.toTripId ? { toTripId: tagId(tag, rule.toTripId) } : {}),
  };
}

function buildPreferredAliasRules(
  rule: MotisTransferRule,
  feed: TransferFeedInput,
  mapping: CoverageMapping | undefined,
  tripRoute: ReadonlyMap<string, string>,
  routeIds: ReadonlySet<string>,
  replacements: readonly VerifiedRailReplacement[],
): MotisTransferRule[] {
  if (!mapping) return [];
  const context: TransferAliasContext = { feed, mapping, tripRoute, routeIds, replacements };
  const fromChoices = transferEndpointChoices({
    stopId: rule.fromStopId, routeId: rule.fromRouteId, tripId: rule.fromTripId,
  }, context);
  const toChoices = transferEndpointChoices({
    stopId: rule.toStopId, routeId: rule.toRouteId, tripId: rule.toTripId,
  }, context);

  const aliases: MotisTransferRule[] = [];
  // Each line can fall back to its public timetable on different service dates.
  for (const from of fromChoices) {
    for (const to of toChoices) {
      if (!from.preferred && !to.preferred) continue;
      aliases.push({
        ...rule,
        fromStopId: from.stopId,
        toStopId: to.stopId,
        ...(from.routeId ? { fromRouteId: from.routeId } : {}),
        ...(to.routeId ? { toRouteId: to.routeId } : {}),
        ...(from.tripId ? { fromTripId: from.tripId } : {}),
        ...(to.tripId ? { toTripId: to.tripId } : {}),
      });
    }
  }
  return aliases;
}

function transferEndpointChoices(
  endpoint: TransferEndpoint,
  context: TransferAliasContext,
): TransferEndpointChoice[] {
  const { stopId, routeId, tripId } = endpoint;
  const { feed, mapping, tripRoute, routeIds, replacements } = context;
  const choices: TransferEndpointChoice[] = [];
  if ((!routeId || routeIds.has(routeId)) && (!tripId || tripRoute.has(tripId))) {
    choices.push({
      stopId: tagId(feed.motisTag, stopId),
      ...(routeId ? { routeId: tagId(feed.motisTag, routeId) } : {}),
      ...(tripId ? { tripId: tagId(feed.motisTag, tripId) } : {}),
      preferred: false,
    });
  }
  // There is no verified one-to-one identity for generated preferred trips.
  // A public trip qualifier can stay on this endpoint while the other is aliased.
  if (tripId) return choices;

  const station = preferredStationAlias(mapping, feed.feedId, stopId, routeId, replacements);
  if (station) {
    choices.push({
      stopId: tagId('preferred', `rail:${station.lineCode}:${station.stationCode}`),
      ...(routeId ? { routeId: tagId('preferred', `rail:${station.lineCode}`) } : {}),
      preferred: true,
    });
  }
  return choices;
}

function preferredStationAlias(
  mapping: CoverageMapping,
  feedId: string,
  publicStopId: string,
  routeId: string | undefined,
  replacements: readonly VerifiedRailReplacement[],
): CoverageMapping['stations'][number] | undefined {
  // Coverage is verified per pattern. An uncovered direction must not prevent
  // restrictions from following the stations of a replaced direction.
  const candidates = mapping.stations.filter((station) =>
    station.publicStopIds[feedId]?.includes(publicStopId) &&
    replacements.some((replacement) =>
      (!routeId || replacement.routeId === routeId) &&
      replacement.lineCode === station.lineCode &&
      replacement.stationCodes.includes(station.stationCode),
    ),
  );
  return candidates.length === 1 ? candidates[0] : undefined;
}

function addRule(target: Map<string, MotisTransferRule>, rule: MotisTransferRule): void {
  target.set(JSON.stringify(rule), rule);
}

function compareRules(left: MotisTransferRule, right: MotisTransferRule): number {
  return left.fromStopId.localeCompare(right.fromStopId) ||
    left.toStopId.localeCompare(right.toStopId) ||
    (left.fromRouteId ?? '').localeCompare(right.fromRouteId ?? '') ||
    (left.toRouteId ?? '').localeCompare(right.toRouteId ?? '') ||
    (left.fromTripId ?? '').localeCompare(right.fromTripId ?? '') ||
    (left.toTripId ?? '').localeCompare(right.toTripId ?? '') ||
    left.type.localeCompare(right.type);
}

function tagId(tag: string, originalId: string): string {
  validateTag(tag);
  return `${tag}_${originalId}`;
}

function validateTag(value: string): void {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(value)) {
    throw new Error(`MOTIS dataset tag must use letters, digits, or hyphens without underscores: ${value}`);
  }
}
