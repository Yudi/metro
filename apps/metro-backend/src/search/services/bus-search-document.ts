import { getBusRouteDisplayId, getBusStopAgencyIds, getBusStopDisplayId } from '@metro/shared/utils';
import { transitConfig } from '../../cities/transit-city';
import {
  normalizeBusSourceAgency,
  parseBusFares,
  supportsBusRealtime,
} from '../../geography/services/bus-catalog.utils';
import { extractBusPlatform } from '../../transit-data/physical-stop-matcher';
import type { RouteDocument, StopDocument } from './typesense.service';

export function formatBusRouteDocument(route: RouteDocument) {
  const sourceAgency = normalizeBusSourceAgency(route.sourceAgency, route.route_id);
  return {
    ...route,
    id: route.route_id,
    serviceArea: transitConfig.areas.forRoute(route.route_long_name),
    sourceAgency,
    sourceId: getBusRouteDisplayId({ routeId: route.route_id, sourceId: route.sourceId }),
    supportsRealtime:
      route.supportsRealtime !== false &&
      supportsBusRealtime(route.route_id, route.sourceAgency, route.route_type),
    fares: parseBusFares(route.faresJson),
  };
}

export function getStopServiceArea(stop: StopDocument) {
  // Address evidence also works on existing indexes without a rebuild.
  return transitConfig.areas.forAddress(stop.stop_name, stop.stop_desc, stop.serviceAreaId);
}

export function formatBusStopDocument(stop: StopDocument) {
  const sourceAgency = normalizeBusSourceAgency(stop.sourceAgency, stop.stop_id);
  const mergedStopIds = stop.mergedStopIds?.length
    ? stop.mergedStopIds
    : [stop.stop_id];
  const agencies = getBusStopAgencyIds({
    stopId: stop.stop_id,
    sourceAgency,
    mergedStopIds,
    agencies: stop.agencies,
  }, transitConfig.city);
  return {
    ...stop,
    id: stop.stop_id,
    serviceArea: getStopServiceArea(stop),
    sourceAgency,
    sourceId: getBusStopDisplayId({ stopId: stop.stop_id, sourceId: stop.sourceId }),
    platformCode: extractBusPlatform(
      stop.stop_name,
      stop.stop_desc,
      stop.platformCode,
    ),
    mergedStopIds,
    agencies,
  };
}
