import { SAO_PAULO_CITY } from '@metro/shared/cities';
import {
  type FavoriteRailLineOption,
  type RailLineStatus,
  formatTransitTime,
  getOlhoVivoDestination,
  getTransitTimeDifferenceMinutes,
  getContrastColor,
  getRailLineByCode,
  getRealtimeStopCode,
  getBusRouteDisplayId,
  busRouteAgencyLabel,
  busAgencyForRoute,
  busStopAgencyLabels,
  hasScheduledStopData,
  hasScheduledDepartures,
  formatBusFare,
  formatScheduledBusDepartureTime,
  normalizeHexColor,
} from '@metro/shared/utils';
import type { LiteScheduledBusDeparture } from '../../shared/search/lite-search.service';
import type { LiteArrivalLine } from '../../shared/realtime/lite-realtime.service';
import type {
  BusRouteInsight,
  BusRouteGraphQL,
  BusStopInsight,
} from './dashboard.types';

export function routeColor(route: BusRouteInsight | BusRouteGraphQL): string {
  return normalizeHexColor(route.color, '475569');
}

export function routeTextColor(
  route: BusRouteInsight | BusRouteGraphQL,
): string {
  return normalizeHexColor(route.textColor, 'ffffff');
}

export function lineName(code: number): string {
  return getRailLineByCode(code)?.fullName ?? `Linha ${code}`;
}

export function lineColor(code: number): string {
  return getRailLineByCode(code)?.colorHex ?? '#475569';
}

export function lineTextColor(code: number): string {
  return getContrastColor(lineColor(code));
}

export function formatLineLabel(line: FavoriteRailLineOption): string {
  return `L${line.lineCode}`;
}

export function formatTrainTime(value: string): string {
  return formatTransitTime(value, SAO_PAULO_CITY);
}

export function getBusDestination(line: LiteArrivalLine): string {
  return getOlhoVivoDestination(line);
}

export function getScheduledDepartureTimeParts(departureTime: string): {
  time: string;
  day: string | null;
} {
  const label = formatScheduledDepartureTime(departureTime);
  const separatorIndex = label.indexOf(', ');
  return separatorIndex >= 0
    ? {
        time: label.slice(0, separatorIndex),
        day: label.slice(separatorIndex + 2),
      }
    : { time: label, day: null };
}

export function hasScheduledServiceData(stop: BusStopInsight): boolean {
  return hasScheduledStopData(stop, SAO_PAULO_CITY);
}

export function hasBusPredictions(stop: BusStopInsight): boolean {
  return getRealtimeStopCode(stop, SAO_PAULO_CITY) !== null;
}

export function formatScheduledDepartureTime(departureTime: string): string {
  return formatScheduledBusDepartureTime(departureTime, new Date(), SAO_PAULO_CITY);
}

export function getScheduledDepartureKey(
  departure: LiteScheduledBusDeparture,
): string {
  return `${departure.routeId}:${departure.tripId}:${departure.directionId}:${departure.departureTime}`;
}

export function routeFareLabel(
  route: BusRouteInsight | BusRouteGraphQL,
): string | null {
  if (route.fares && route.fares.length > 0) {
    return route.fares.map((fare) => formatBusFare(fare)).join(', ');
  }

  return hasScheduledDepartures(route, SAO_PAULO_CITY) ? 'Tarifa não informada' : null;
}

export function routeDisplayId(route: BusRouteInsight): string {
  return getBusRouteDisplayId(route);
}

export function getBusRouteAgencyLabel(route: BusRouteInsight | BusRouteGraphQL): string {
  return busRouteAgencyLabel(route, SAO_PAULO_CITY);
}

export function getBusRouteAgencyKey(route: BusRouteInsight | BusRouteGraphQL): string | null {
  return busAgencyForRoute(route, SAO_PAULO_CITY)?.id ?? null;
}

export function getBusStopAgencies(stop: BusStopInsight) {
  return busStopAgencyLabels(stop, SAO_PAULO_CITY);
}

export function getAgencyLogoPath(agency: string): string {
  return `/public/shared/agencies/${agency}.svg`;
}

export function getMinutesUntilArrival(arrivalTime: string): string {
  const diffMins = getTransitTimeDifferenceMinutes(arrivalTime, SAO_PAULO_CITY);
  if (diffMins === null) {
    return arrivalTime;
  }

  if (diffMins <= 0) {
    return 'Chegando';
  }

  if (diffMins === 1) {
    return 'Em 1 min';
  }

  return `Em ${diffMins} min`;
}

export function statusLabelFormat(statusLabel: string): string {
  switch (statusLabel) {
    case 'Operação Normal':
      return 'Normal';
    case 'Operação Encerrada':
      return 'Encerrada';
    default:
      return statusLabel;
  }
}

export function statusTone(
  status: Pick<RailLineStatus, 'statusColor'> | undefined,
): string {
  if (!status) {
    return 'unknown';
  }

  switch (status.statusColor) {
    case 'verde':
      return 'good';
    case 'amarelo':
      return 'warn';
    case 'vermelho':
      return 'bad';
    default:
      return 'muted';
  }
}
