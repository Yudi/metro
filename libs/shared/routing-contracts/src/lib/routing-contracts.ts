export type RoutingTransitMode = 'BUS' | 'RAIL';
export type RoutingLegMode = RoutingTransitMode | 'WALK';
export type RoutingPreference =
  | 'EARLIEST_ARRIVAL'
  | 'FEWER_TRANSFERS'
  | 'LESS_WALKING';

export interface RoutingLocation {
  latitude: number;
  longitude: number;
  label: string;
}

export interface RoutingRequest {
  origin: RoutingLocation;
  destination: RoutingLocation;
  /** An ISO instant, including its UTC offset. Defaults to now. */
  departureTime?: string;
  modes: RoutingTransitMode[];
  preference: RoutingPreference;
}

export interface RoutingPlace extends RoutingLocation {
  stopId?: string;
  parentStopId?: string;
  stopCode?: string;
  platform?: string;
  /** Missing means unknown, not ground level. */
  level?: number;
}

export interface RoutingGeometry {
  /** Google encoded polyline in latitude/longitude order. */
  points: string;
  precision: number;
}

export interface RoutingStep {
  relativeDirection: string;
  streetName: string;
  distance: number;
  fromLevel?: number;
  toLevel?: number;
}

export interface RoutingBoardingSuggestion {
  featureId: string;
  featureType: string;
  label: string;
  purpose: 'EXIT' | 'TRANSFER' | 'PLATFORM_ACCESS';
  /** Logical car numbers, counted from the front of the moving train. */
  carPositions: number[];
  doorPositions: number[];
  positionLabel: string;
  targetLineCode?: string;
}

export interface RoutingRailGuidance {
  lineCode: string;
  stationCode: string;
  stationName: string;
  directionName: string;
  disembarkingSide?: 'left' | 'right' | 'both';
  suggestions: RoutingBoardingSuggestion[];
  /** Describes the evidence limit, especially for vertical access features. */
  notice: string;
}

/** A scheduled bus trip that can replace a leg without changing its path. */
export interface RoutingBusAlternative {
  id: string;
  routeId: string;
  tripId: string;
  directionId?: string;
  routeShortName?: string;
  routeLongName?: string;
  routeColor?: string;
  routeTextColor?: string;
  headsign?: string;
  startTime: string;
  endTime: string;
  scheduledStartTime: string;
  scheduledEndTime: string;
  /** Seconds. */
  duration: number;
  realTime: boolean;
  estimatedTimetable: boolean;
}

/** Context observed for the service, without identifying the scheduled trip. */
export interface RoutingLiveInfo {
  /** When the source was checked; not a vehicle position timestamp. */
  checkedAt: string;
  status?: string;
  nextArrivalTime?: string;
  notice: string;
}

export interface RoutingLeg {
  id: string;
  mode: RoutingLegMode;
  from: RoutingPlace;
  to: RoutingPlace;
  startTime: string;
  endTime: string;
  scheduledStartTime: string;
  scheduledEndTime: string;
  /** Seconds. All durations in the routing contract use seconds. */
  duration: number;
  /** Meters. Transit feeds may not report a distance. */
  distance?: number;
  realTime: boolean;
  /** True for a feed using estimated intermediate stop times. */
  estimatedTimetable: boolean;
  routeId?: string;
  routeShortName?: string;
  routeLongName?: string;
  routeColor?: string;
  routeTextColor?: string;
  directionId?: string;
  headsign?: string;
  tripId?: string;
  tripTo?: RoutingPlace;
  intermediateStops: RoutingPlace[];
  geometry?: RoutingGeometry;
  steps: RoutingStep[];
  walkKind?: 'ACCESS' | 'TRANSFER' | 'EGRESS' | 'DIRECT';
  interlineWithPreviousLeg?: boolean;
  railGuidance?: RoutingRailGuidance;
  liveInfo?: RoutingLiveInfo;
  /** Distinct bus services with the same verified stops and geometry. */
  busAlternatives?: RoutingBusAlternative[];
}

export interface RoutingItinerary {
  id: string;
  startTime: string;
  endTime: string;
  duration: number;
  transfers: number;
  walkingDuration: number;
  /** Meters. */
  walkingDistance: number;
  legs: RoutingLeg[];
}

export interface RoutingPlan {
  status: 'OK' | 'NO_ROUTES' | 'UNAVAILABLE';
  itineraries: RoutingItinerary[];
  warnings: string[];
  generatedAt: string;
}

/** Sort only the alternatives actually returned by the routing engine. */
export function rankRoutingItineraries(
  itineraries: readonly RoutingItinerary[],
  preference: RoutingPreference,
): RoutingItinerary[] {
  const scored = itineraries.map((item) => ({
    item,
    arrival: Date.parse(item.endTime) + reportedSuspensionRankingScore(item),
  }));
  scored.sort(({ item: left, arrival: leftArrival }, { item: right, arrival: rightArrival }) => {
    const arrival = leftArrival - rightArrival;
    if (preference === 'FEWER_TRANSFERS') {
      return left.transfers - right.transfers || arrival;
    }
    if (preference === 'LESS_WALKING') {
      return left.walkingDistance - right.walkingDistance ||
        left.walkingDuration - right.walkingDuration || arrival;
    }
    return arrival || left.transfers - right.transfers ||
      left.walkingDuration - right.walkingDuration;
  });
  return scored.map(({ item }) => item);
}

/** An advisory selection preference, never a forecast delay. */
function reportedSuspensionRankingScore(itinerary: RoutingItinerary): number {
  const suspended = itinerary.legs.some((leg) =>
    leg.liveInfo?.status === 'Paralisada' || leg.liveInfo?.status === 'OperacaoEncerrada',
  );
  return suspended ? 10 * 60_000 : 0;
}
