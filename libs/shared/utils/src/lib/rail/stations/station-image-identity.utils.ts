import { getStationDisplayName, isStationMergeException } from '../../cities/sp/rail/stations/station-merge.utils';
import { hardNormalizeString } from '../../common/strings.utils';
import { getRailStationIdentityKey } from '../rail-station-favorite.utils';

/** Image identities preserve the physical station boundary for merge exceptions. */
export function getRailStationImageIdentityKey(
  stationName: string,
  lineId?: string | number | null,
): string | undefined {
  if (!isStationMergeException(stationName)) {
    return getRailStationIdentityKey(stationName);
  }

  const qualifier = stationName.match(/\(\s*linha\s*(\d+)\s*\)/i)?.[1];
  const lineCode = Number(qualifier ?? String(lineId ?? '').replace(/^L/i, ''));
  // An unqualified exception cannot safely identify a physical station.
  if (!Number.isSafeInteger(lineCode) || lineCode <= 0) return undefined;

  return hardNormalizeString(getStationDisplayName(stationName, lineCode));
}
