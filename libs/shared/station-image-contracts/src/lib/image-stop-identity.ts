import { DEFAULT_CITY, type TransitCity } from '@metro/shared/cities';

/** Canonical media identity without changing the public transit catalog's IDs. */
export function getImageStopId(
  stopId: string,
  sourceAgency?: string,
  sourceId?: string | null,
  city: TransitCity = DEFAULT_CITY,
): string {
  if (stopId.includes(':')) return stopId;
  const agency = sourceAgency?.trim().toLowerCase()
    || city.busAgencies?.find((item) => item.unqualifiedIds)?.id;
  if (!agency) throw new Error('A stop image requires a source namespace');
  return `${agency}:${sourceId?.trim() || stopId}`;
}
