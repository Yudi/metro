import { createHash } from 'node:crypto';
import type { RoutingLeg, RoutingPlace, RoutingRequest, RoutingStep } from '@metro/shared/routing-contracts';

export const GEOMETRY_WARNING = 'Parte do traçado ou das instruções de caminhada está indisponível.';
const MAX_TEXT_LENGTH = 256;
const MAX_OPAQUE_ID_LENGTH = 128 * 1024;
const MOTIS_RAIL_MODES = new Set([
  'SUBWAY',
  'SUBURBAN',
  'REGIONAL_RAIL',
  'TRAM',
  'FUNICULAR',
]);

export function normalizeMode(
  value: unknown,
  requestedModes: readonly RoutingRequest['modes'][number][],
): RoutingLeg['mode'] | undefined {
  if (value === 'WALK') return 'WALK';
  if (value === 'BUS') {
    return requestedModes.includes('BUS') ? 'BUS' : undefined;
  }
  if (MOTIS_RAIL_MODES.has(asText(value) ?? '')) {
    return requestedModes.includes('RAIL') ? 'RAIL' : undefined;
  }
  return undefined;
}

export function normalizePlace(value: unknown): RoutingPlace | undefined {
  if (!isRecord(value)) return undefined;
  const label = boundedText(value['name']);
  const latitude = finiteNumber(value['lat']);
  const longitude = finiteNumber(value['lon']);
  if (
    !label ||
    latitude === undefined ||
    latitude < -90 ||
    latitude > 90 ||
    longitude === undefined ||
    longitude < -180 ||
    longitude > 180
  ) {
    return undefined;
  }

  const level = finiteNumber(value['level']);
  const platform =
    boundedText(value['track']) ?? boundedText(value['scheduledTrack']);
  return {
    label,
    latitude,
    longitude,
    ...optionalIdentifier('stopId', value['stopId']),
    ...optionalIdentifier('stopCode', value['stopCode']),
    ...optionalIdentifier('parentStopId', value['parentId']),
    ...(platform ? { platform } : {}),
    ...(level === undefined ? {} : { level }),
  };
}

export function normalizePlaces(value: unknown): RoutingPlace[] | undefined {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return undefined;
  const result: RoutingPlace[] = [];
  for (const place of value) {
    const normalized = normalizePlace(place);
    if (!normalized) return undefined;
    result.push(normalized);
  }
  return result;
}

export function normalizeGeometry(value: unknown): RoutingLeg['geometry'] | undefined {
  if (!isRecord(value)) return undefined;
  const points = boundedText(value['points'], 1_000_000);
  const precision = nonNegativeInteger(value['precision']);
  if (!points || precision === undefined) return undefined;
  return { points, precision };
}

export function normalizeSteps(value: unknown, warnings: string[]): RoutingStep[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    warnings.push(GEOMETRY_WARNING);
    return [];
  }

  const steps: RoutingStep[] = [];
  for (const candidate of value) {
    if (!isRecord(candidate)) {
      warnings.push(GEOMETRY_WARNING);
      continue;
    }
    const relativeDirection = boundedText(candidate['relativeDirection']);
    const distance = nonNegativeNumber(candidate['distance']);
    if (!relativeDirection || distance === undefined) {
      warnings.push(GEOMETRY_WARNING);
      continue;
    }
    const fromLevel = finiteNumber(candidate['fromLevel']);
    const toLevel = finiteNumber(candidate['toLevel']);
    steps.push({
      relativeDirection,
      streetName: boundedText(candidate['streetName']) ?? '',
      distance,
      ...(fromLevel === undefined ? {} : { fromLevel }),
      ...(toLevel === undefined ? {} : { toLevel }),
    });
  }
  return steps;
}

export function optionalProperty<K extends string>(
  key: K,
  value: unknown,
): Partial<Record<K, string>> {
  const text = boundedText(value);
  return text ? ({ [key]: text } as Partial<Record<K, string>>) : {};
}

export function optionalIdentifier<K extends string>(
  key: K,
  value: unknown,
): Partial<Record<K, string>> {
  const identifier = boundedIdentifier(value);
  return identifier ? ({ [key]: identifier } as Partial<Record<K, string>>) : {};
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asText(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function boundedText(
  value: unknown,
  maxLength = MAX_TEXT_LENGTH,
): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = stripControlCharacters(value)
    .trim()
    .slice(0, maxLength);
  return text || undefined;
}

export function boundedIdentifier(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 4096 ||
    containsControlCharacters(value)
  ) {
    return undefined;
  }
  return value;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

export function nonNegativeNumber(value: unknown): number | undefined {
  const number = finiteNumber(value);
  return number !== undefined && number >= 0 ? number : undefined;
}

export function nonNegativeInteger(value: unknown): number | undefined {
  const number = nonNegativeNumber(value);
  return number !== undefined && Number.isInteger(number)
    ? number
    : undefined;
}

export function isoDateTime(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length > 40 ||
    !/(?:Z|[+-]\d{2}:\d{2})$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  ) {
    return undefined;
  }
  return value;
}

export function boundedOpaqueId(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_OPAQUE_ID_LENGTH ||
    containsControlCharacters(value)
  ) {
    return undefined;
  }
  return value;
}

export function localId(value: string): string {
  return `routing:${createHash('sha256').update(value).digest('hex')}`;
}

export function isMissingOpaqueId(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

export function isRawWalkLeg(value: unknown): boolean {
  return isRecord(value) && value['mode'] === 'WALK';
}

export function stableDirectWalkIdentity(legs: readonly unknown[]): string {
  const identity = legs.map((value) => {
    const leg = isRecord(value) ? value : {};
    const from = identityPlace(leg['from']);
    const to = identityPlace(leg['to']);
    const geometry = isRecord(leg['legGeometry'])
      ? leg['legGeometry']['points']
      : undefined;
    const geometryText = boundedText(geometry, 1_000_000) ?? '';
    const geometryLength = typeof geometry === 'string' ? geometry.length : 0;
    const geometryHash = createHash('sha256')
      .update(geometryText)
      .update(`:${geometryLength}`)
      .digest('hex');

    return [
      'WALK',
      from,
      to,
      isoDateTime(leg['startTime']) ?? '',
      isoDateTime(leg['endTime']) ?? '',
      nonNegativeNumber(leg['duration']) ?? null,
      nonNegativeNumber(leg['distance']) ?? null,
      geometryHash,
    ];
  });
  return JSON.stringify(identity);
}

function identityPlace(value: unknown): unknown[] {
  if (!isRecord(value)) return [];
  return [
    finiteNumber(value['lat']) ?? null,
    finiteNumber(value['lon']) ?? null,
    boundedIdentifier(value['stopId']) ?? '',
    boundedIdentifier(value['parentId']) ?? '',
  ];
}

function stripControlCharacters(value: string): string {
  // Encoded paths can reach a million characters. Avoid expanding clean
  // strings into per-character arrays on every leg.
  if (!containsControlCharacters(value)) return value;
  return Array.from(value)
    .filter((character) => {
      const code = character.charCodeAt(0);
      return code >= 32 && code !== 127;
    })
    .join('');
}

function containsControlCharacters(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
