import { HttpClient, HttpContext } from '@angular/common/http';
import { Service, inject } from '@angular/core';
import { API_BASE_URL, USE_SERVER_GRAPHQL_TIMEOUT } from '@metro/shared/api';
import type {
  RoutingItinerary,
  RoutingLeg,
  RoutingLocation,
  RoutingPlan,
  RoutingBusAlternative,
  RoutingPlace,
  RoutingRailGuidance,
  RoutingRequest,
  RoutingStep,
} from '@metro/shared/routing-contracts';
import { map } from 'rxjs';

type ObjectValue = Record<string, unknown>;

function isObject(value: unknown): value is ObjectValue {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requiredObject(value: unknown): ObjectValue {
  if (!isObject(value)) throw new Error('Journey plan unavailable');
  return value;
}

function requiredString(object: ObjectValue, key: string): string {
  const value = object[key];
  if (typeof value !== 'string') throw new Error('Journey plan unavailable');
  return value;
}

function requiredNumber(object: ObjectValue, key: string): number {
  const value = object[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('Journey plan unavailable');
  }
  return value;
}

function requiredBoolean(object: ObjectValue, key: string): boolean {
  const value = object[key];
  if (typeof value !== 'boolean') throw new Error('Journey plan unavailable');
  return value;
}

function optionalString(object: ObjectValue, key: string): string | undefined {
  const value = object[key];
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'string') throw new Error('Journey plan unavailable');
  return value;
}

function optionalNumber(object: ObjectValue, key: string): number | undefined {
  const value = object[key];
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('Journey plan unavailable');
  }
  return value;
}

function optionalBoolean(object: ObjectValue, key: string): boolean | undefined {
  const value = object[key];
  if (value === null || value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new Error('Journey plan unavailable');
  return value;
}

function nullableArray(value: unknown): unknown[] {
  if (value === null || value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Journey plan unavailable');
  return value;
}

function normalizeLocation(value: unknown): RoutingLocation {
  const object = requiredObject(value);
  return {
    latitude: requiredNumber(object, 'latitude'),
    longitude: requiredNumber(object, 'longitude'),
    label: requiredString(object, 'label'),
  };
}

function normalizePlace(value: unknown): RoutingPlace {
  const object = requiredObject(value);
  const stopId = optionalString(object, 'stopId');
  const parentStopId = optionalString(object, 'parentStopId');
  const stopCode = optionalString(object, 'stopCode');
  const platform = optionalString(object, 'platform');
  const level = optionalNumber(object, 'level');
  return {
    ...normalizeLocation(object),
    ...(stopId !== undefined ? { stopId } : {}),
    ...(parentStopId !== undefined ? { parentStopId } : {}),
    ...(stopCode !== undefined ? { stopCode } : {}),
    ...(platform !== undefined ? { platform } : {}),
    ...(level !== undefined ? { level } : {}),
  };
}

function normalizeStep(value: unknown): RoutingStep {
  const object = requiredObject(value);
  const fromLevel = optionalNumber(object, 'fromLevel');
  const toLevel = optionalNumber(object, 'toLevel');
  return {
    relativeDirection: requiredString(object, 'relativeDirection'),
    streetName: requiredString(object, 'streetName'),
    distance: requiredNumber(object, 'distance'),
    ...(fromLevel !== undefined ? { fromLevel } : {}),
    ...(toLevel !== undefined ? { toLevel } : {}),
  };
}

function normalizeGuidance(value: unknown): RoutingRailGuidance | undefined {
  if (value === null || value === undefined) return undefined;
  const object = requiredObject(value);
  const side = optionalString(object, 'disembarkingSide');
  if (side !== undefined && !['left', 'right', 'both'].includes(side)) {
    throw new Error('Journey plan unavailable');
  }
  const suggestions = nullableArray(object['suggestions']).map((value) => {
    const suggestion = requiredObject(value);
    const purpose = requiredString(suggestion, 'purpose');
    if (!['EXIT', 'TRANSFER', 'PLATFORM_ACCESS'].includes(purpose)) {
      throw new Error('Journey plan unavailable');
    }
    const targetLineCode = optionalString(suggestion, 'targetLineCode');
    return {
      featureId: requiredString(suggestion, 'featureId'),
      featureType: requiredString(suggestion, 'featureType'),
      label: requiredString(suggestion, 'label'),
      purpose: purpose as RoutingRailGuidance['suggestions'][number]['purpose'],
      carPositions: nullableArray(suggestion['carPositions']).map((position) => {
        if (typeof position !== 'number' || !Number.isFinite(position)) {
          throw new Error('Journey plan unavailable');
        }
        return position;
      }),
      doorPositions: nullableArray(suggestion['doorPositions']).map((position) => {
        if (typeof position !== 'number' || !Number.isFinite(position)) {
          throw new Error('Journey plan unavailable');
        }
        return position;
      }),
      positionLabel: requiredString(suggestion, 'positionLabel'),
      ...(targetLineCode !== undefined ? { targetLineCode } : {}),
    };
  });
  const directionName = optionalString(object, 'directionName');
  const notice = optionalString(object, 'notice');
  return {
    lineCode: requiredString(object, 'lineCode'),
    stationCode: requiredString(object, 'stationCode'),
    stationName: requiredString(object, 'stationName'),
    directionName: directionName ?? '',
    suggestions,
    notice: notice ?? '',
    ...(side !== undefined
      ? { disembarkingSide: side as RoutingRailGuidance['disembarkingSide'] }
      : {}),
  };
}

function serviceFields(object: ObjectValue) {
  return {
    id: requiredString(object, 'id'),
    startTime: requiredString(object, 'startTime'),
    endTime: requiredString(object, 'endTime'),
    scheduledStartTime: requiredString(object, 'scheduledStartTime'),
    scheduledEndTime: requiredString(object, 'scheduledEndTime'),
    duration: requiredNumber(object, 'duration'),
    realTime: requiredBoolean(object, 'realTime'),
    estimatedTimetable: requiredBoolean(object, 'estimatedTimetable'),
    directionId: optionalString(object, 'directionId'),
    routeShortName: optionalString(object, 'routeShortName'),
    routeLongName: optionalString(object, 'routeLongName'),
    routeColor: optionalString(object, 'routeColor'),
    routeTextColor: optionalString(object, 'routeTextColor'),
    headsign: optionalString(object, 'headsign'),
  };
}

function normalizeBusAlternative(value: unknown): RoutingBusAlternative {
  const object = requiredObject(value);
  return {
    ...serviceFields(object),
    routeId: requiredString(object, 'routeId'),
    tripId: requiredString(object, 'tripId'),
  };
}

function normalizeLeg(value: unknown): RoutingLeg {
  const object = requiredObject(value);
  const mode = requiredString(object, 'mode');
  if (!['BUS', 'RAIL', 'WALK'].includes(mode)) {
    throw new Error('Journey plan unavailable');
  }
  const walkKind = optionalString(object, 'walkKind');
  if (
    walkKind !== undefined &&
    !['ACCESS', 'TRANSFER', 'EGRESS', 'DIRECT'].includes(walkKind)
  ) {
    throw new Error('Journey plan unavailable');
  }
  const interlineWithPreviousLeg = optionalBoolean(
    object,
    'interlineWithPreviousLeg',
  );
  const geometryValue = object['geometry'];
  let geometry: RoutingLeg['geometry'];
  if (geometryValue !== null && geometryValue !== undefined) {
    const geometryObject = requiredObject(geometryValue);
    const points = optionalString(geometryObject, 'points');
    const precision = optionalNumber(geometryObject, 'precision');
    if (points !== undefined && precision !== undefined) {
      geometry = { points, precision };
    }
  }
  const tripToValue = object['tripTo'];
  const tripTo = tripToValue === null || tripToValue === undefined
    ? undefined
    : normalizePlace(tripToValue);
  const railGuidance = normalizeGuidance(object['railGuidance']);
  const liveInfoValue = object['liveInfo'];
  const liveInfoObject = liveInfoValue == null ? undefined : requiredObject(liveInfoValue);
  const liveInfo = liveInfoObject ? {
    checkedAt: requiredString(liveInfoObject, 'checkedAt'),
    notice: requiredString(liveInfoObject, 'notice'),
    status: optionalString(liveInfoObject, 'status'),
    nextArrivalTime: optionalString(liveInfoObject, 'nextArrivalTime'),
  } : undefined;
  const busAlternatives = nullableArray(object['busAlternatives']).map(
    normalizeBusAlternative,
  );
  return {
    ...serviceFields(object),
    mode: mode as RoutingLeg['mode'],
    from: normalizePlace(object['from']),
    to: normalizePlace(object['to']),
    distance: optionalNumber(object, 'distance'),
    routeId: optionalString(object, 'routeId'),
    tripId: optionalString(object, 'tripId'),
    intermediateStops: nullableArray(object['intermediateStops']).map(normalizePlace),
    steps: nullableArray(object['steps']).map(normalizeStep),
    tripTo,
    geometry,
    walkKind: walkKind as RoutingLeg['walkKind'],
    interlineWithPreviousLeg,
    railGuidance,
    liveInfo,
    ...(busAlternatives.length > 0 ? { busAlternatives } : {}),
  };
}

function normalizeItinerary(value: unknown): RoutingItinerary {
  const object = requiredObject(value);
  return {
    id: requiredString(object, 'id'),
    startTime: requiredString(object, 'startTime'),
    endTime: requiredString(object, 'endTime'),
    duration: requiredNumber(object, 'duration'),
    transfers: requiredNumber(object, 'transfers'),
    walkingDuration: requiredNumber(object, 'walkingDuration'),
    walkingDistance: requiredNumber(object, 'walkingDistance'),
    legs: nullableArray(object['legs']).map(normalizeLeg),
  };
}

function normalizePlan(value: unknown): RoutingPlan {
  const object = requiredObject(value);
  const status = requiredString(object, 'status');
  if (!['OK', 'NO_ROUTES', 'UNAVAILABLE'].includes(status)) {
    throw new Error('Journey plan unavailable');
  }
  const warnings = nullableArray(object['warnings']).filter(
    (warning): warning is string => typeof warning === 'string',
  );
  return {
    status: status as RoutingPlan['status'],
    generatedAt: requiredString(object, 'generatedAt'),
    warnings,
    itineraries: nullableArray(object['itineraries']).map(normalizeItinerary),
  };
}

function normalizeResponse(value: unknown): RoutingPlan {
  const response = requiredObject(value);
  const errors = response['errors'];
  if (Array.isArray(errors) && errors.length > 0) {
    throw new Error('Journey plan unavailable');
  }
  const data = response['data'];
  if (data === null || data === undefined) {
    throw new Error('Journey plan unavailable');
  }
  const plan = requiredObject(data)['planJourney'];
  if (plan === null || plan === undefined) {
    throw new Error('Journey plan unavailable');
  }
  return normalizePlan(plan);
}

const PLAN_JOURNEY_QUERY = `
  query PlanJourney($request: JourneyPlanInput!) {
    planJourney(request: $request) {
      status
      warnings
      generatedAt
      itineraries {
        id
        startTime
        endTime
        duration
        transfers
        walkingDuration
        walkingDistance
        legs {
          id
          mode
          from { latitude longitude label stopId stopCode parentStopId platform level }
          to { latitude longitude label stopId stopCode parentStopId platform level }
          startTime
          endTime
          scheduledStartTime
          scheduledEndTime
          duration
          distance
          realTime
          estimatedTimetable
          routeId
          directionId
          routeShortName
          routeLongName
          routeColor
          routeTextColor
          headsign
          tripId
          tripTo { latitude longitude label stopId stopCode parentStopId platform level }
          intermediateStops { latitude longitude label stopId stopCode parentStopId platform level }
          geometry { points precision }
          liveInfo { checkedAt status nextArrivalTime notice }
          steps { relativeDirection streetName distance fromLevel toLevel }
          walkKind
          interlineWithPreviousLeg
          busAlternatives {
            id
            routeId
            tripId
            directionId
            routeShortName
            routeLongName
            routeColor
            routeTextColor
            headsign
            startTime
            endTime
            scheduledStartTime
            scheduledEndTime
            duration
            realTime
            estimatedTimetable
          }
          railGuidance {
            lineCode
            stationCode
            stationName
            directionName
            disembarkingSide
            notice
            suggestions {
              featureId
              featureType
              label
              purpose
              carPositions
              doorPositions
              positionLabel
              targetLineCode
            }
          }
        }
      }
    }
  }
`;

@Service()
export class JourneyPlanningService {
  private readonly http = inject(HttpClient);
  private readonly apiUrl = `${inject(API_BASE_URL)}/graphql`;

  plan(request: RoutingRequest) {
    return this.http
      .post<unknown>(
        this.apiUrl,
        { query: PLAN_JOURNEY_QUERY, variables: { request } },
        {
          // HDD-backed searches and bounded transfer retries can exceed the
          // ordinary GraphQL deadline. Unsubscribing still cancels the request.
          context: new HttpContext().set(USE_SERVER_GRAPHQL_TIMEOUT, true),
        },
      )
      .pipe(map((response) => normalizeResponse(response)));
  }
}
