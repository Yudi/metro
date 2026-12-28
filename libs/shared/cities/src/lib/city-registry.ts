import type { TransitCity } from './city';
import { SAO_PAULO_CITY } from './sp';

export const SUPPORTED_CITIES = [SAO_PAULO_CITY] as const satisfies readonly TransitCity[];
export type SupportedCityId = (typeof SUPPORTED_CITIES)[number]['id'];
export type SupportedCity = TransitCity & { readonly id: SupportedCityId };
export const DEFAULT_CITY: SupportedCity = SAO_PAULO_CITY;

export function getCity(id: string): SupportedCity | undefined {
  return SUPPORTED_CITIES.find((city) => city.id === id);
}

/** The first segment of an application URL, excluding matrix/query parameters. */
export function cityFromUrl(url: string): SupportedCity {
  return getCity(url.split(/[/?#;]/, 2)[1] ?? '') ?? DEFAULT_CITY;
}

/** Build an absolute application path without losing query strings or fragments. */
export function cityPath(path = '', cityId: string = DEFAULT_CITY.id): string {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(cityId)) {
    throw new Error('Invalid city identifier');
  }
  if (path.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(path)) {
    throw new Error('Expected an internal application path');
  }
  const relative = path.replace(/^\/+/, '');
  if (
    relative === cityId ||
    relative.startsWith(`${cityId}/`) ||
    relative.startsWith(`${cityId}?`) ||
    relative.startsWith(`${cityId}#`)
  ) {
    return `/${relative}`;
  }
  return `/${cityId}${relative && !/^[?#]/.test(relative) ? '/' : ''}${relative}`;
}

/** Preserve the selected city across the full and Lite deployment bases. */
export function cityWebsiteUrl(app: 'app' | 'lite', city: TransitCity, path = ''): string {
  return `https://metro.yudi.com.br/${app}${cityPath(path, city.id)}`;
}

/**
 * Namespace name-derived place IDs at their source. Existing São Paulo slugs
 * predate city routes and must remain stable even if the default city changes.
 * Feed-qualified stop IDs already identify the same stop across catalogs.
 */
export function catalogPlaceKey(slug: string, cityId: string): string {
  return cityId === SAO_PAULO_CITY.id ? slug : `${cityId}_${slug}`;
}
