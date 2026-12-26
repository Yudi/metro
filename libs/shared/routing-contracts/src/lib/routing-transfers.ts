import type { RoutingItinerary, RoutingLeg } from './routing-contracts';

/** Explicit GTFS transfer rules, using MOTIS's source-tagged identities. */
export interface RoutingTransferRule {
  fromStopId: string;
  toStopId: string;
  fromRouteId?: string;
  toRouteId?: string;
  fromTripId?: string;
  toTripId?: string;
  type: 'MINIMUM_TIME' | 'FORBIDDEN' | 'ALLOWED';
  minimumSeconds?: number;
}

export interface RoutingTransferCheck {
  allowed: boolean;
  forbidden: boolean;
  /** Largest applicable source or fallback minimum, useful for a retry. */
  minimumSeconds: number;
  /** Source minimum for a rejected connection; excludes the fallback margin. */
  retryMinimumSeconds?: number;
  /** Boarding time to add after walking when an unknown connection is rejected. */
  retryBoardingMarginSeconds?: number;
}

export function parseRoutingTransferRules(payload: unknown): RoutingTransferRule[] {
  if (!isRecord(payload) || payload['version'] !== 1 ||
    !Array.isArray(payload['rules']) || payload['rules'].length > 100_000) {
    throw new Error('Invalid routing transfer rules');
  }
  return payload['rules'].map((value: unknown) => {
    if (!isRecord(value) || !validId(value['fromStopId']) || !validId(value['toStopId'])) {
      throw new Error('Invalid routing transfer identity');
    }
    const type = value['type'];
    if (type !== 'MINIMUM_TIME' && type !== 'FORBIDDEN' && type !== 'ALLOWED') {
      throw new Error('Invalid routing transfer type');
    }
    const rule: RoutingTransferRule = { fromStopId: value['fromStopId'], toStopId: value['toStopId'], type };
    for (const key of ['fromRouteId', 'toRouteId', 'fromTripId', 'toTripId'] as const) {
      const id = value[key];
      if (id === undefined) continue;
      if (!validId(id)) throw new Error('Invalid routing transfer qualifier');
      rule[key] = id;
    }
    if (type === 'MINIMUM_TIME') {
      const minimum = value['minimumSeconds'];
      if (typeof minimum !== 'number' || !Number.isSafeInteger(minimum) || minimum < 0 || minimum > 86_400) {
        throw new Error('Invalid routing transfer minimum');
      }
      rule.minimumSeconds = minimum;
    }
    return rule;
  });
}

/**
 * Enforce source restrictions without shrinking walks or retiming services.
 * Source minima include walking. An unknown connection needs its physical walk
 * plus the fallback boarding margin, rather than spending that margin walking.
 */
export function validateRoutingTransfers(
  itinerary: RoutingItinerary,
  rules: readonly RoutingTransferRule[],
  defaultBoardingMarginSeconds = 0,
): RoutingTransferCheck {
  let previous: RoutingLeg | undefined;
  let walkingSeconds = 0;
  const result: RoutingTransferCheck = { allowed: true, forbidden: false, minimumSeconds: 0 };
  for (const leg of itinerary.legs) {
    if (leg.mode === 'WALK') {
      if (previous) walkingSeconds += leg.duration;
      continue;
    }
    if (previous && !leg.interlineWithPreviousLeg) {
      const from = previous;
      const matches = rules.filter((rule) => matchesTransfer(rule, from, leg));
      const priority = matches.reduce((maximum, rule) => Math.max(maximum, specificity(rule, from, leg)), 0);
      const applicable = matches.filter((rule) => specificity(rule, from, leg) === priority);
      // Explicit source rules win over an optional conservative fallback. In
      // particular, timed transfers (GTFS type 1) may be shorter than it.
      const sourceMinimum = applicable.reduce((maximum, rule) =>
        Math.max(maximum, rule.type === 'MINIMUM_TIME' ? rule.minimumSeconds ?? 0 : 0), 0);
      const fallbackMinimum = defaultBoardingMarginSeconds > 0
        ? walkingSeconds + defaultBoardingMarginSeconds : 0;
      const minimum = applicable.length ? sourceMinimum : fallbackMinimum;
      const forbidden = applicable.some((rule) => rule.type === 'FORBIDDEN');
      const elapsed = (Date.parse(leg.startTime) - Date.parse(previous.endTime)) / 1000;
      result.minimumSeconds = Math.max(result.minimumSeconds, minimum);
      result.forbidden ||= forbidden;
      if (forbidden || !Number.isFinite(elapsed) || elapsed < minimum) {
        result.allowed = false;
        if (!forbidden && applicable.length && sourceMinimum > 0) {
          result.retryMinimumSeconds = Math.max(result.retryMinimumSeconds ?? 0, sourceMinimum);
        } else if (!forbidden && !applicable.length && defaultBoardingMarginSeconds > 0) {
          result.retryBoardingMarginSeconds = defaultBoardingMarginSeconds;
        }
      }
    }
    previous = leg;
    walkingSeconds = 0;
  }
  return result;
}

function matchesTransfer(rule: RoutingTransferRule, from: RoutingLeg, to: RoutingLeg): boolean {
  return [from.to.stopId, from.to.parentStopId].includes(rule.fromStopId) &&
    [to.from.stopId, to.from.parentStopId].includes(rule.toStopId) &&
    (!rule.fromRouteId || rule.fromRouteId === from.routeId) &&
    (!rule.toRouteId || rule.toRouteId === to.routeId) &&
    (!rule.fromTripId || rule.fromTripId === from.tripId) &&
    (!rule.toTripId || rule.toTripId === to.tripId);
}

function specificity(rule: RoutingTransferRule, from: RoutingLeg, to: RoutingLeg): number {
  // GTFS qualifier precedence: trip pair, opposite trip/route, one trip,
  // route pair, one route, then stop-only. Actual platform beats parent station.
  const qualifiers = rule.fromTripId && rule.toTripId ? 6 :
    (rule.fromTripId && rule.toRouteId) || (rule.fromRouteId && rule.toTripId) ? 5 :
    rule.fromTripId || rule.toTripId ? 4 :
    rule.fromRouteId && rule.toRouteId ? 3 :
    rule.fromRouteId || rule.toRouteId ? 2 : 1;
  return qualifiers * 4 + Number(rule.fromStopId === from.to.stopId) + Number(rule.toStopId === to.from.stopId);
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 &&
    !Array.from(value).some((character) => character.charCodeAt(0) < 32);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
