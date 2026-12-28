import { DEFAULT_CITY, type TransitBusAgency, type TransitCity } from '@metro/shared/cities';

/**
 * A fare published by a bus feed.
 *
 * The currency is kept with the value because different feeds may publish
 * fares in different currencies and the UI must not infer it from the price.
 */
export interface BusFare {
  price: number;
  currency: string;
}

export interface BusRouteIdentityLike {
  routeId: string;
  favoriteCode?: string | null;
  sourceAgency?: string | null;
  sourceId?: string | null;
  supportsRealtime?: boolean | null;
}

export interface BusStopIdentityLike {
  stopId: string;
  sourceAgency?: string | null;
  sourceId?: string | null;
  mergedStopIds?: string[] | null;
}

export interface BusAgencySortableLike {
  routeId: string;
  sourceAgency?: string | null;
}

/**
 * Returns the globally unique application identity for a route.
 *
 * Route short names are presentation values and can collide between feeds
 * (for example, an SPTrans 001 and an Artesp 001).
 */
export function getBusRouteIdentity(route: BusRouteIdentityLike): string {
  return route.favoriteCode?.trim() || route.routeId;
}

export function getBusRouteDisplayId(
  route: Pick<BusRouteIdentityLike, 'routeId' | 'sourceId'>,
): string {
  const sourceId = route.sourceId?.trim();
  if (sourceId) {
    return sourceId;
  }

  return route.routeId.replace(/^[^:/]+[:/]/, '');
}

export function getBusStopIdentityAliases(stop: BusStopIdentityLike): string[] {
  return Array.from(
    new Set(
      [stop.stopId, ...(stop.mergedStopIds ?? [])]
        .map((id) => id?.trim())
        .filter((id): id is string => Boolean(id)),
    ),
  );
}

export function getBusStopDisplayId(
  stop: Pick<BusStopIdentityLike, 'stopId' | 'sourceId'>,
): string {
  const sourceId = stop.sourceId?.trim();
  if (sourceId) {
    return sourceId;
  }

  return stop.stopId.replace(/^[^:/]+[:/]/, '');
}

export function normalizeBusSourceAgency(
  sourceAgency: string | null | undefined,
): string | null {
  const normalized = sourceAgency?.trim().toLowerCase();
  return normalized || null;
}

type BusCity = Pick<TransitCity, 'busAgencies'>;

function qualifiedAgency(id: string): string | undefined {
  return /^([^:/]+)[:/]/.exec(id.trim())?.[1]?.toLowerCase();
}

/** A namespace wins over stale metadata. Only legacy bare IDs inherit an agency. */
export function resolveBusAgency(
  id: string,
  sourceAgency?: string | null,
  city: BusCity = DEFAULT_CITY,
): string {
  return qualifiedAgency(id) ?? normalizeBusSourceAgency(sourceAgency)
    ?? city.busAgencies?.find((agency) => agency.unqualifiedIds)?.id ?? '';
}

export function busAgencyForRoute(
  route: BusAgencySortableLike,
  city: BusCity = DEFAULT_CITY,
): TransitBusAgency | undefined {
  const id = resolveBusAgency(route.routeId, route.sourceAgency, city);
  return city.busAgencies?.find((agency) => agency.id === id);
}

export function busRouteAgencyLabel(
  route: BusAgencySortableLike,
  city: BusCity = DEFAULT_CITY,
): string {
  return busAgencyForRoute(route, city)?.name
    ?? resolveBusAgency(route.routeId, route.sourceAgency, city).toUpperCase();
}

export function usesRouteIdForVehicles(
  route: BusAgencySortableLike,
  city: BusCity = DEFAULT_CITY,
): boolean {
  return busAgencyForRoute(route, city)?.vehicleKey === 'routeId';
}

export function supportsBusPredictions(
  route: BusRouteIdentityLike,
  city: BusCity = DEFAULT_CITY,
): boolean {
  const agency = busAgencyForRoute(route, city);
  const declared = normalizeBusSourceAgency(route.sourceAgency);
  return agency?.predictions === true && (!declared || declared === agency.id)
    && (route.supportsRealtime === undefined || route.supportsRealtime === true);
}

export function hasScheduledDepartures(
  route: BusAgencySortableLike,
  city: BusCity = DEFAULT_CITY,
): boolean {
  return busAgencyForRoute(route, city)?.scheduledDepartures === true;
}

export function busAgencyRank(id: string, city: BusCity = DEFAULT_CITY): number {
  const agencies = city.busAgencies ?? [];
  const index = agencies.findIndex((agency) => agency.id === id);
  return index === -1 ? agencies.length : index;
}

export function getBusAgencyOrder(route: BusAgencySortableLike, city: BusCity = DEFAULT_CITY): number {
  return busAgencyRank(resolveBusAgency(route.routeId, route.sourceAgency, city), city);
}

function memberAgency(stop: BusStopIdentityLike, id: string, city: BusCity): string {
  // Only the primary ID is described by sourceAgency. Other bare members
  // retain their original source even when another member represents the stop.
  return resolveBusAgency(id, id === stop.stopId ? stop.sourceAgency : undefined, city);
}

export function getBusStopAgencyIds(
  stop: BusStopIdentityLike & { agencies?: readonly string[] | null },
  city: BusCity = DEFAULT_CITY,
): string[] {
  const agencies = new Set((stop.agencies ?? []).map((id) => id.trim().toLowerCase()));
  for (const id of getBusStopIdentityAliases(stop)) {
    agencies.add(memberAgency(stop, id, city));
  }
  return [...agencies].filter(Boolean).sort((a, b) =>
    busAgencyRank(a, city) - busAgencyRank(b, city) || a.localeCompare(b),
  );
}

export function busStopAgencyLabels(
  stop: BusStopIdentityLike & { agencies?: readonly string[] | null },
  city: BusCity = DEFAULT_CITY,
): Array<{ key: string | null; label: string }> {
  const ids = getBusStopAgencyIds(stop, city);
  const known = city.busAgencies?.filter((agency) => ids.includes(agency.id)) ?? [];
  if (known.length) return known.map(({ id, name }) => ({ key: id, label: name }));

  const source = stop.sourceAgency?.trim() || ids[0];
  return source ? [{ key: null, label: source }] : [];
}

export function getRealtimeStopCode(
  stop: BusStopIdentityLike,
  city: BusCity = DEFAULT_CITY,
): string | null {
  for (const id of getBusStopIdentityAliases(stop)) {
    const agency = memberAgency(stop, id, city);
    if (city.busAgencies?.some((item) => item.id === agency && item.predictions)) {
      return getBusStopDisplayId({ stopId: id }) || null;
    }
  }
  return null;
}

export function getScheduledStopAgency(
  stop: BusStopIdentityLike,
  city: BusCity = DEFAULT_CITY,
): TransitBusAgency | undefined {
  const aliases = getBusStopIdentityAliases(stop);
  return city.busAgencies?.find((agency) =>
    agency.scheduledDepartures && aliases.some((id) => memberAgency(stop, id, city) === agency.id),
  );
}

export function hasScheduledStopData(stop: BusStopIdentityLike, city: BusCity = DEFAULT_CITY): boolean {
  return getScheduledStopAgency(stop, city) !== undefined;
}

export function sortBusRoutesByAgency<T extends BusAgencySortableLike>(
  routes: T[],
  city: BusCity = DEFAULT_CITY,
): T[] {
  return routes
    .map((route, index) => ({ route, index }))
    .sort(
      (a, b) =>
        getBusAgencyOrder(a.route, city) - getBusAgencyOrder(b.route, city) ||
        a.index - b.index,
    )
    .map(({ route }) => route);
}

export function formatBusFare(fare: BusFare): string {
  if (!Number.isFinite(fare.price)) {
    return 'Tarifa indisponível';
  }

  try {
    return new Intl.NumberFormat('pt-BR', {
      style: 'currency',
      currency: fare.currency,
    }).format(fare.price);
  } catch {
    return `${fare.currency} ${fare.price.toFixed(2)}`;
  }
}

export function formatScheduledBusDepartureTime(
  departureTime: string,
  now = new Date(),
  city: Pick<TransitCity, 'locale' | 'timeZone'> = DEFAULT_CITY,
): string {
  const parsed = new Date(departureTime);
  if (Number.isFinite(parsed.getTime())) {
    const timeFormatter = new Intl.DateTimeFormat(city.locale, {
      timeZone: city.timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    const dateFormatter = new Intl.DateTimeFormat(city.locale, {
      timeZone: city.timeZone,
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
    });

    const departureDate = dateFormatter.format(parsed);
    if (departureDate === dateFormatter.format(now)) {
      return timeFormatter.format(parsed);
    }

    // Compare calendar days instead of assuming a fixed 24-hour offset.
    const dayNumber = (date: Date) => {
      const parts = dateFormatter.formatToParts(date);
      const part = (type: string) => Number(parts.find((item) => item.type === type)?.value);
      return Date.UTC(part('year'), part('month') - 1, part('day'));
    };
    if (dayNumber(parsed) - dayNumber(now) === 86_400_000) {
      return `${timeFormatter.format(parsed)}, amanhã`;
    }

    const weekday = new Intl.DateTimeFormat(city.locale, {
      timeZone: city.timeZone,
      weekday: 'short',
    })
      .format(parsed)
      .replace('.', '');
    return `${timeFormatter.format(parsed)}, ${weekday}`;
  }

  const isoTime = /T(\d{1,2}:\d{2})/.exec(departureTime);
  if (isoTime?.[1]) {
    return isoTime[1];
  }

  const time = /^(\d{1,2}:\d{2})/.exec(departureTime);
  return time?.[1] ?? departureTime;
}

/** Keep one group per feed-qualified route, ordered by its next departure. */
export function groupScheduledBusDepartures<
  T extends { routeId: string; departureTime: string },
>(
  departures: readonly T[],
  limitPerRoute = 5,
  groupKey: (departure: T) => string = (departure) => departure.routeId,
): Array<{ routeId: string; departures: T[] }> {
  const groups = new Map<string, { routeId: string; departures: T[] }>();
  const chronological = [...departures].sort(
    (a, b) => Date.parse(a.departureTime) - Date.parse(b.departureTime),
  );
  for (const departure of chronological) {
    const key = groupKey(departure);
    let group = groups.get(key);
    if (!group) {
      group = { routeId: key, departures: [] };
      groups.set(key, group);
    }
    if (group.departures.length < limitPerRoute) {
      group.departures.push(departure);
    }
  }
  return [...groups.values()];
}
