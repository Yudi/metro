import type { RoutingItinerary, RoutingRequest } from '@metro/shared/routing-contracts';

export const ROUTING_LIVE_ENRICHER = Symbol('ROUTING_LIVE_ENRICHER');

/** Keeps static planning usable without constructing database-backed live integrations. */
export interface RoutingLiveEnricher {
  enrich(itineraries: RoutingItinerary[], request: RoutingRequest, signal: AbortSignal): Promise<RoutingItinerary[]>;
}
