import { catalogPlaceKey, DEFAULT_CITY } from '@metro/shared/cities';
import { getStationDisplayName, isStationMergeException } from '../../cities/sp/rail/stations/station-merge.utils';
import { hardNormalizeString } from '../../common/strings.utils';
import { getRailStationIdentityKey } from '../rail-station-favorite.utils';

/** Image identities preserve the physical station boundary for merge exceptions. */
export function getRailStationImageIdentityKey(
  stationName: string,
  lineId?: string | number | null,
  cityId: string = DEFAULT_CITY.id,
): string | undefined {
  if (!isStationMergeException(stationName)) {
    return catalogPlaceKey(getRailStationIdentityKey(stationName), cityId);
  }

  const qualifier = stationName.match(/\(\s*linha\s*(\d+)\s*\)/i)?.[1];
  const lineCode = Number(qualifier ?? String(lineId ?? '').replace(/^L/i, ''));
  // An unqualified exception cannot safely identify a physical station.
  if (!Number.isSafeInteger(lineCode) || lineCode <= 0) return undefined;

  return catalogPlaceKey(hardNormalizeString(getStationDisplayName(stationName, lineCode)), cityId);
}
