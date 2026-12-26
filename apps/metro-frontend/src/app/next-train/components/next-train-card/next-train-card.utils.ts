import type { NextTrainArrival } from '../../next-train.types';
import type {
  ScheduledDepartureForDisplay,
  TrainDirectionView,
} from './next-train-card.types';
import {
  formatScheduledRailTime,
  getStaticRailStationsByLine,
  hardNormalizeString,
} from '@metro/shared/utils';
import type {
  ExtendedNextTrainLineCode,
  RailScheduledService,
  StaticRailStation,
} from '@metro/shared/utils';

export type ScheduledServiceForDisplay = RailScheduledService;

export interface ScheduledDirection {
  readonly terminal: string;
  readonly destinationNames: ReadonlySet<string>;
  readonly nextService: ScheduledServiceForDisplay;
  readonly intervalLabel: string | undefined;
  readonly followingDepartures: readonly ScheduledDepartureForDisplay[];
}

export function compareArrivalTimes(
  first: NextTrainArrival,
  second: NextTrainArrival,
): number {
  const firstMinutes = getMinutesUntilArrival(first.arrivalTime);
  const secondMinutes = getMinutesUntilArrival(second.arrivalTime);
  if (firstMinutes === null || secondMinutes === null) {
    return first.arrivalTime.localeCompare(second.arrivalTime);
  }
  return firstMinutes - secondMinutes;
}

function getMinutesUntilArrival(arrivalTime: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(arrivalTime);
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;

  const now = new Date();
  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  const difference = hours * 60 + minutes - currentMinutes;

  // Clock-only live arrivals belong to the nearest half-day. Keep recent
  // arrivals in the past while ordering correctly across midnight.
  if (difference < -12 * 60) return difference + 24 * 60;
  if (difference > 12 * 60) return difference - 24 * 60;
  return difference;
}

/** Editorial terminal order. Station positions, including future extensions,
 * come from the catalog rather than from this list of current endpoints.
 */
const DIRECTION_ANCHORS: Partial<
  Record<ExtendedNextTrainLineCode, readonly [string, string]>
> = {
  L1: ['TUC', 'JAB'],
  L2: ['VMD', 'VPT'],
  L3: ['BFU', 'ITQ'],
  L4: ['VLS', 'LUZ'],
  L5: ['CPR', 'CKB'],
  L6: ['JOP', 'PDZ'],
  L7: ['BFU', 'JUN'],
  L8: ['JPR', 'ABU'],
  L9: ['OSA', 'VAG'],
  L10: ['BFU', 'RGS'],
  L11: ['BFU', 'EST'],
  L12: ['BAS', 'CMV'],
  L13: ['EGO', 'AGU'],
  L15: ['VPT', 'IGT'],
  L17: ['MOB', 'JDA'],
};

export function sortDirections(
  directions: readonly TrainDirectionView[],
  lineCode: ExtendedNextTrainLineCode,
  stations: readonly StaticRailStation[] = getStaticRailStationsByLine(
    lineCode,
  ) ?? [],
): TrainDirectionView[] {
  const anchors = DIRECTION_ANCHORS[lineCode];
  if (!anchors) return [...directions];

  const firstAnchorIndex = stations.findIndex(
    (station) => station.code === anchors[0],
  );
  const lastAnchorIndex = stations.findIndex(
    (station) => station.code === anchors[1],
  );
  if (
    firstAnchorIndex < 0 ||
    lastAnchorIndex < 0 ||
    firstAnchorIndex === lastAnchorIndex
  ) {
    return [...directions];
  }

  const stationIndexes = new Map<string, number>();
  stations.forEach((station, index) => {
    for (const name of [
      station.code,
      station.name,
      ...(station.alternativeNames ?? []),
    ]) {
      stationIndexes.set(hardNormalizeString(name), index);
    }
  });
  const direction = Math.sign(lastAnchorIndex - firstAnchorIndex);
  const position = (terminal: string): number => {
    const index = stationIndexes.get(hardNormalizeString(terminal));
    return index === undefined
      ? Number.POSITIVE_INFINITY
      : (index - firstAnchorIndex) * direction;
  };

  return [...directions].sort((first, second) => {
    const firstPosition = position(first.terminal);
    const secondPosition = position(second.terminal);
    if (firstPosition === secondPosition) return 0;
    return firstPosition - secondPosition;
  });
}

export function getScheduledServiceInstant(
  service: ScheduledServiceForDisplay,
): number | null {
  const value = service.nextArrivalAt ?? service.nextDepartureAt;
  if (!value) {
    return null;
  }

  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function groupScheduledServices(
  services: readonly RailScheduledService[],
  resolveDirection: (service: ScheduledServiceForDisplay) => string,
): ScheduledDirection[] {
  const grouped = new Map<
    string,
    { terminal: string; services: ScheduledServiceForDisplay[] }
  >();

  for (const service of services) {
    if (
      !service.destinationName?.trim() ||
      !service.originStationName?.trim() ||
      getScheduledServiceInstant(service) === null
    ) {
      continue;
    }

    const terminal = resolveDirection(service);
    if (!terminal) {
      continue;
    }

    const key = hardNormalizeString(terminal);
    const existing = grouped.get(key);
    if (existing) {
      existing.services.push(service);
    } else {
      grouped.set(key, { terminal, services: [service] });
    }
  }

  return [...grouped.values()].map(
    ({ terminal, services: groupedServices }) => {
      const sortedServices = [...groupedServices].sort(
        (first, second) =>
          (getScheduledServiceInstant(first) ?? Number.POSITIVE_INFINITY) -
          (getScheduledServiceInstant(second) ?? Number.POSITIVE_INFINITY),
      );
      const nextService = sortedServices[0];
      const intervalLabel = nextService.intervalLabel?.trim() || undefined;

      return {
        terminal,
        destinationNames: new Set(
          groupedServices.map((service) => service.destinationName),
        ),
        nextService,
        intervalLabel,
        followingDepartures: nextService.followingDepartures ?? [],
      };
    },
  );
}

export function formatScheduledServiceTime(
  service: RailScheduledService,
  timeZone: string,
  now = new Date(),
): string {
  return formatScheduledRailTime(
    service.nextArrivalAt ?? service.nextDepartureAt,
    timeZone,
    now,
  );
}

export function getScheduledServiceLocation(
  service: ScheduledServiceForDisplay,
): string {
  if (service.nextArrivalAt) {
    return service.arrivalEstimated === false
      ? 'Saída programada'
      : 'Estimativa pela programação';
  }

  const originName = service.originStationName?.trim();
  return originName ? `Saída programada de ${originName}` : 'Saída programada';
}

export function formatScheduledDepartureTime(
  departure: ScheduledDepartureForDisplay,
  timeZone: string,
  now = new Date(),
): string {
  return formatScheduledRailTime(
    departure.arrivalAt ?? departure.departureAt,
    timeZone,
    now,
  );
}

export function getScheduledDepartureLocation(
  departure: ScheduledDepartureForDisplay,
): string {
  return departure.arrivalAt
    ? 'Estimativa pela programação'
    : 'Saída programada';
}
