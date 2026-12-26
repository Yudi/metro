import {
  validateRoutingTransfers,
  type RoutingItinerary,
  type RoutingTransferCheck,
  type RoutingTransferRule,
} from '@metro/shared/routing-contracts';
import { motisStaticTripIdForTransferRules } from './motis-source-identities';

/**
 * Evaluate source-qualified GTFS trip rules against MOTIS run instances while
 * preserving the engine IDs in the returned journey.
 */
export function validateMotisRoutingTransfers(
  itinerary: RoutingItinerary,
  rules: readonly RoutingTransferRule[],
  defaultBoardingMarginSeconds = 0,
): RoutingTransferCheck {
  let changed = false;
  const legs = itinerary.legs.map((leg) => {
    const staticTripId = motisStaticTripIdForTransferRules(leg);
    if (!staticTripId || staticTripId === leg.tripId) return leg;
    changed = true;
    return { ...leg, tripId: staticTripId };
  });

  return validateRoutingTransfers(
    changed ? { ...itinerary, legs } : itinerary,
    rules,
    defaultBoardingMarginSeconds,
  );
}
