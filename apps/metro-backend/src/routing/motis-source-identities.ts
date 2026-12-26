import type { RoutingLeg } from '@metro/shared/routing-contracts';

const MOTIS_TRIP_INSTANCE = /^\d{8}_\d{2}:\d{2}_([A-Za-z0-9-]+)_(.+)$/;

/** MOTIS source tags are validated not to contain underscores. */
export function motisDatasetTag(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) {
    return undefined;
  }
  if (Array.from(value).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)) {
    return undefined;
  }
  const separator = value.indexOf('_');
  if (separator <= 0) return undefined;

  const tag = value.slice(0, separator);
  return /^[A-Za-z0-9-]+$/.test(tag) ? tag : undefined;
}

/** Return the static source-qualified trip ID only for a matching MOTIS instance. */
export function motisStaticTripIdForTransferRules(
  leg: RoutingLeg,
): string | undefined {
  const instance = leg.tripId?.match(MOTIS_TRIP_INSTANCE);
  if (!instance) return undefined;

  const instanceTag = instance[1];
  const sourceTags = [
    leg.routeId,
    leg.from.stopId,
    leg.from.parentStopId,
    leg.to.stopId,
    leg.to.parentStopId,
    ...leg.intermediateStops.flatMap((stop) => [
      stop.stopId,
      stop.parentStopId,
    ]),
  ]
    .map(motisDatasetTag)
    .filter((tag): tag is string => tag !== undefined);
  const uniqueSourceTags = new Set(sourceTags);

  if (uniqueSourceTags.size !== 1 || !uniqueSourceTags.has(instanceTag)) {
    return undefined;
  }

  const rawTripId = instance[2];
  return rawTripId ? `${instanceTag}_${rawTripId}` : undefined;
}
