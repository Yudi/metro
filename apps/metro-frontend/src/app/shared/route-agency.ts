import type { TransitCity } from '@metro/shared/cities';
import {
  AGENCIES_DATA,
  getAgencyIconPath,
  getRouteAgency,
  resolveBusAgency,
  TransitAgency,
  type BusAgencySortableLike,
} from '@metro/shared/utils';

interface RouteReference extends BusAgencySortableLike {
  /** Use only for rail lines and legacy records which could be rail. */
  railReference?: string;
}

/** A bus route's display code alone cannot identify its operator. */
export function routeAgencyId(route: RouteReference, city: TransitCity): string {
  const rail = !route.sourceAgency && route.railReference
    ? getRouteAgency(route.railReference)
    : undefined;
  return rail ?? resolveBusAgency(route.routeId, route.sourceAgency, city);
}

export function routeAgencyIdentity(route: RouteReference, city: TransitCity) {
  const id = routeAgencyId(route, city);
  if (!id) return null;
  const agency = Object.values(TransitAgency).find((value) => value === id);
  return {
    name: city.busAgencies?.find((candidate) => candidate.id === id)?.name
      ?? (agency ? AGENCIES_DATA[agency].shortName : id.toUpperCase()),
    iconPath: agency ? getAgencyIconPath(agency) : null,
  };
}
