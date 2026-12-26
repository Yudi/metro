import type { RoutingGeometry } from '@metro/shared/routing-contracts';

const MAX_GEOMETRY_LENGTH = 100_000;
const MAX_GEOMETRY_POINTS = 20_000;

/** Compare coordinate paths exactly after decoding precision and redundant collinear points. */
export function sameRoutingGeometryPath(
  primary: RoutingGeometry,
  candidate: RoutingGeometry,
): boolean {
  if (
    primary.precision === candidate.precision &&
    primary.points === candidate.points
  ) {
    return true;
  }

  const primaryPath = routingGeometryPathKey(primary);
  return primaryPath !== undefined &&
    primaryPath === routingGeometryPathKey(candidate);
}

export function routingGeometryPathKey(
  geometry: RoutingGeometry,
): string | undefined {
  const points = decodePolyline(geometry);
  if (!points) return undefined;

  const canonical = removeRedundantPoints(points);
  return canonical.length >= 2
    ? canonical.map(([latitude, longitude]) => `${latitude},${longitude}`).join(';')
    : undefined;
}

function decodePolyline(
  geometry: RoutingGeometry,
): Array<[bigint, bigint]> | undefined {
  if (
    geometry.points.length > MAX_GEOMETRY_LENGTH ||
    geometry.precision < 4 ||
    geometry.precision > 7
  ) {
    return undefined;
  }

  const coordinates: Array<[bigint, bigint]> = [];
  let index = 0;
  let latitude = 0;
  let longitude = 0;
  const scale = 10 ** geometry.precision;

  while (index < geometry.points.length) {
    const latitudeDelta = readPolylineDelta(geometry.points, index);
    if (!latitudeDelta) return undefined;
    index = latitudeDelta.nextIndex;

    const longitudeDelta = readPolylineDelta(geometry.points, index);
    if (!longitudeDelta) return undefined;
    index = longitudeDelta.nextIndex;

    latitude += latitudeDelta.value;
    longitude += longitudeDelta.value;
    if (
      !Number.isSafeInteger(latitude) ||
      !Number.isSafeInteger(longitude) ||
      Math.abs(latitude) > 90 * scale ||
      Math.abs(longitude) > 180 * scale ||
      coordinates.length >= MAX_GEOMETRY_POINTS
    ) {
      return undefined;
    }
    coordinates.push([BigInt(latitude), BigInt(longitude)]);
  }

  const targetScale = 10 ** (7 - geometry.precision);
  return coordinates.map(([lat, lon]) => [lat * BigInt(targetScale), lon * BigInt(targetScale)]);
}

export function routingGeometryCoordinates(
  geometry: RoutingGeometry,
): Array<[number, number]> | undefined {
  return decodePolyline(geometry)?.map(([lat, lon]) => [Number(lat) / 10_000_000, Number(lon) / 10_000_000]);
}

export function encodeRoutingCoordinates(
  coordinates: readonly [number, number][],
  precision: number,
): RoutingGeometry {
  const scale = 10 ** precision;
  let latitude = 0;
  let longitude = 0;
  let points = '';
  const encode = (delta: number): string => {
    let value = delta < 0 ? -delta * 2 - 1 : delta * 2;
    let result = '';
    while (value >= 32) {
      result += String.fromCharCode((value % 32) + 32 + 63);
      value = Math.floor(value / 32);
    }
    return result + String.fromCharCode(value + 63);
  };
  for (const [lat, lon] of coordinates) {
    const nextLatitude = Math.round(lat * scale);
    const nextLongitude = Math.round(lon * scale);
    points += encode(nextLatitude - latitude) + encode(nextLongitude - longitude);
    latitude = nextLatitude;
    longitude = nextLongitude;
  }
  return { points, precision };
}

function readPolylineDelta(
  value: string,
  startIndex: number,
): { value: number; nextIndex: number } | undefined {
  let index = startIndex;
  let result = 0;
  let factor = 1;

  while (index < value.length && factor <= Number.MAX_SAFE_INTEGER / 32) {
    const code = value.charCodeAt(index);
    if (code < 63 || code > 126) return undefined;
    const chunk = code - 63;
    result += (chunk & 0x1f) * factor;
    index += 1;
    if ((chunk & 0x20) === 0) {
      const delta = result % 2 === 1
        ? -Math.floor(result / 2) - 1
        : Math.floor(result / 2);
      return Number.isSafeInteger(delta)
        ? { value: delta, nextIndex: index }
        : undefined;
    }
    factor *= 32;
  }

  return undefined;
}

function removeRedundantPoints(
  points: readonly [bigint, bigint][],
): Array<[bigint, bigint]> {
  const result: Array<[bigint, bigint]> = [];
  for (const point of points) {
    const previous = result[result.length - 1];
    if (previous && samePoint(previous, point)) continue;

    while (result.length >= 2) {
      const before = result[result.length - 2];
      const middle = result[result.length - 1];
      if (!before || !middle || !isRedundantCollinearPoint(before, middle, point)) break;
      result.pop();
    }
    result.push([point[0], point[1]]);
  }
  return result;
}

function samePoint(left: readonly bigint[], right: readonly bigint[]): boolean {
  return left[0] === right[0] && left[1] === right[1];
}

function isRedundantCollinearPoint(
  start: readonly [bigint, bigint],
  middle: readonly [bigint, bigint],
  end: readonly [bigint, bigint],
): boolean {
  const latitudeCross = (middle[0] - start[0]) * (end[1] - middle[1]);
  const longitudeCross = (middle[1] - start[1]) * (end[0] - middle[0]);
  if (latitudeCross !== longitudeCross) return false;

  return isBetween(middle[0], start[0], end[0]) &&
    isBetween(middle[1], start[1], end[1]);
}

function isBetween(value: bigint, left: bigint, right: bigint): boolean {
  return value >= (left < right ? left : right) &&
    value <= (left > right ? left : right);
}
