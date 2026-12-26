import type { RoutingGeometry, RoutingPlace, RoutingStep } from '@metro/shared/routing-contracts';
import { encodeRoutingCoordinates, routingGeometryCoordinates } from './routing.bus-path';

type Coordinate = [number, number];
const MATCH_TOLERANCE_METERS = 2;
const MAX_CONNECTOR_METERS = 250;

export function walkingDistanceMeters(left: Coordinate, right: Coordinate): number {
  const radians = (value: number) => value * Math.PI / 180;
  const a = Math.sin(radians(right[0] - left[0]) / 2) ** 2 +
    Math.cos(radians(left[0])) * Math.cos(radians(right[0])) *
    Math.sin(radians(right[1] - left[1]) / 2) ** 2;
  return 6_371_000 * 2 * Math.asin(Math.sqrt(Math.min(1, a)));
}

/** Upstream includes off-network connector time, but omits their geometry/distance. */
export function restoreWalkingConnectors(
  from: RoutingPlace,
  to: RoutingPlace,
  geometry: RoutingGeometry | undefined,
  distance: number | undefined,
  steps: RoutingStep[],
): { geometry?: RoutingGeometry; distance?: number; steps: RoutingStep[]; invalid?: boolean } {
  const unchanged = { geometry, distance, steps };
  if (!geometry || distance === undefined) return unchanged;
  const points = routingGeometryCoordinates(geometry);
  if (!points || points.length < 2) return unchanged;
  const start: Coordinate = [from.latitude, from.longitude];
  const end: Coordinate = [to.latitude, to.longitude];
  const startGap = walkingDistanceMeters(start, points[0]);
  const endGap = walkingDistanceMeters(points[points.length - 1], end);
  if (startGap > MAX_CONNECTOR_METERS || endGap > MAX_CONNECTOR_METERS) {
    return { ...unchanged, invalid: true };
  }
  const prepend = startGap > MATCH_TOLERANCE_METERS;
  const append = endGap > MATCH_TOLERANCE_METERS;
  if (!prepend && !append) return unchanged;
  const complete = [...(prepend ? [start] : []), ...points, ...(append ? [end] : [])];
  let completeDistance = 0;
  for (let index = 1; index < complete.length; index += 1) {
    completeDistance += walkingDistanceMeters(complete[index - 1], complete[index]);
  }
  const connectorStep = (meters: number): RoutingStep => ({
    relativeDirection: 'CONTINUE', streetName: '', distance: meters,
  });
  return {
    geometry: encodeRoutingCoordinates(complete, geometry.precision),
    // Some responses already include the connector distance: never add it twice.
    distance: Math.max(distance, completeDistance),
    steps: [
      ...(prepend ? [connectorStep(startGap)] : []),
      ...steps,
      ...(append ? [connectorStep(endGap)] : []),
    ],
  };
}
