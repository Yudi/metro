import { describe, expect, it } from '@jest/globals';
import type { RoutingItinerary, RoutingLeg } from './routing-contracts';
import { rankRoutingItineraries } from './routing-contracts';
import { parseRoutingTransferRules, validateRoutingTransfers } from './routing-transfers';
import type { RoutingTransferRule } from './routing-transfers';

const first: RoutingLeg = {
  id: 'first', mode: 'RAIL', routeId: 'rail_L1', tripId: 'rail_trip1',
  from: { label: 'Origem', latitude: -23.5, longitude: -46.6 },
  to: { label: 'Conexão', latitude: -23.51, longitude: -46.61, stopId: 'rail_platform1', parentStopId: 'rail_station' },
  startTime: '2026-10-16T12:00:00Z', endTime: '2026-10-16T12:10:00Z',
  scheduledStartTime: '2026-10-16T12:00:00Z', scheduledEndTime: '2026-10-16T12:10:00Z',
  duration: 600, realTime: false, estimatedTimetable: false, intermediateStops: [], steps: [],
};
const next: RoutingLeg = {
  ...first, id: 'next', routeId: 'rail_L2', tripId: 'rail_trip2',
  from: { ...first.to, stopId: 'rail_platform2' },
  to: { label: 'Destino', latitude: -23.52, longitude: -46.62 },
  startTime: '2026-10-16T12:15:00Z', endTime: '2026-10-16T12:25:00Z',
};
const journey: RoutingItinerary = {
  id: 'journey', startTime: first.startTime, endTime: next.endTime,
  duration: 1500, transfers: 1, walkingDistance: 80, walkingDuration: 120,
  legs: [first, { ...first, id: 'walk', mode: 'WALK', duration: 120, walkKind: 'TRANSFER' }, next],
};
const minimum: RoutingTransferRule = { fromStopId: 'rail_platform1', toStopId: 'rail_platform2', type: 'MINIMUM_TIME', minimumSeconds: 480 };

describe('explicit routing transfer constraints', () => {
  it('counts walking and waiting together and rejects a missed connection without changing it', () => {
    expect(validateRoutingTransfers(journey, [minimum])).toEqual({ allowed: false, forbidden: false, minimumSeconds: 480, retryMinimumSeconds: 480 });
    expect(journey.legs[2].startTime).toBe('2026-10-16T12:15:00Z');
    const later = { ...journey, legs: [first, { ...next, startTime: '2026-10-16T12:18:00Z' }] };
    expect(validateRoutingTransfers(later, [minimum]).allowed).toBe(true);
  });

  it('enforces a prohibition even when OSM supplies a fast footpath', () => {
    expect(validateRoutingTransfers(journey, [{ ...minimum, type: 'FORBIDDEN' }])).toMatchObject({ allowed: false, forbidden: true });
  });

  it('uses a fallback margin only for unknown connections, preserving explicit timed transfers', () => {
    const short = { ...journey, legs: [first, { ...next, startTime: '2026-10-16T12:11:00Z' }] };
    expect(validateRoutingTransfers(short, [], 120).allowed).toBe(false);
    expect(validateRoutingTransfers(short, [{ ...minimum, type: 'ALLOWED' }], 120).allowed).toBe(true);
    expect(validateRoutingTransfers(short, [{ ...minimum, minimumSeconds: 60 }], 120).allowed).toBe(true);
    expect(validateRoutingTransfers(short, [{ ...minimum, minimumSeconds: 90 }], 120).allowed).toBe(false);
  });

  it('applies a parent-station rule to its distinct platforms', () => {
    expect(validateRoutingTransfers(journey, [{ ...minimum, fromStopId: 'rail_station', toStopId: 'rail_station' }]).allowed).toBe(false);
  });

  it.each([0, 60, 119, 120])('requires boarding time after a four-minute walk with %i seconds left', (boardingSeconds) => {
    const walk = { ...journey.legs[1], duration: 240 };
    const boarding = new Date(Date.parse(first.endTime) + (240 + boardingSeconds) * 1000).toISOString();
    const option = { ...journey, legs: [first, walk, { ...next, startTime: boarding }] };
    const check = validateRoutingTransfers(option, [], 120);
    expect(check.allowed).toBe(boardingSeconds >= 120);
    expect(check.minimumSeconds).toBe(360);
    expect(check.retryBoardingMarginSeconds).toBe(boardingSeconds < 120 ? 120 : undefined);
    expect(check.retryMinimumSeconds).toBeUndefined();
  });

  it('keeps source elapsed-time minima and timed connections separate from the fallback boarding margin', () => {
    const option = { ...journey, legs: [first, { ...journey.legs[1], duration: 300 }, next] };
    expect(validateRoutingTransfers(option, [], 120).allowed).toBe(false);
    expect(validateRoutingTransfers(option, [{ ...minimum, minimumSeconds: 300 }], 120).allowed).toBe(true);
    expect(validateRoutingTransfers(option, [{ ...minimum, type: 'ALLOWED' }], 120).allowed).toBe(true);
  });

  it('uses trip-specific exceptions ahead of a general station prohibition', () => {
    const blocked: RoutingTransferRule = { fromStopId: 'rail_station', toStopId: 'rail_station', type: 'FORBIDDEN' };
    const exception: RoutingTransferRule = { ...minimum, type: 'ALLOWED', fromTripId: first.tripId, toTripId: next.tripId };
    expect(validateRoutingTransfers(journey, [blocked, exception]).allowed).toBe(true);
    expect(validateRoutingTransfers(journey, [blocked, { ...exception, toTripId: 'rail_otherTrip' }]).allowed).toBe(false);
  });

  it('matches actual identities rather than merged station labels', () => {
    const unrelated = { ...minimum, fromStopId: 'other_platform', toStopId: 'other_platform2' };
    expect(validateRoutingTransfers(journey, [unrelated]).allowed).toBe(true);
  });

  it('does not require an alighting transfer for stay-seated continuation', () => {
    const through = { ...journey, legs: [first, { ...next, interlineWithPreviousLeg: true }] };
    expect(validateRoutingTransfers(through, [{ ...minimum, type: 'FORBIDDEN' }]).allowed).toBe(true);
  });

  it('rejects invalid rule files rather than silently ignoring their restrictions', () => {
    expect(parseRoutingTransferRules({ version: 1, rules: [minimum] })).toEqual([minimum]);
    expect(() => parseRoutingTransferRules({ version: 2, rules: [] })).toThrow();
    expect(() => parseRoutingTransferRules({ version: 1, rules: [{ ...minimum, minimumSeconds: -1 }] })).toThrow();
    expect(() => parseRoutingTransferRules({ version: 1, rules: [{ ...minimum, toStopId: '' }] })).toThrow();
  });
});

describe('route preference ranking', () => {
  const fastest = { ...journey, id: 'fastest', transfers: 2, walkingDistance: 500 };
  const direct = { ...journey, id: 'direct', transfers: 0, endTime: '2026-10-16T12:35:00Z', walkingDistance: 400 };
  const lessWalking = { ...journey, id: 'lessWalking', transfers: 1, endTime: '2026-10-16T12:40:00Z', walkingDistance: 100 };
  const alternatives = [lessWalking, direct, fastest];
  it.each([
    ['EARLIEST_ARRIVAL', 'fastest'],
    ['FEWER_TRANSFERS', 'direct'],
    ['LESS_WALKING', 'lessWalking'],
  ] as const)('ranks %s using the selected cost while retaining alternatives', (preference, winner) => {
    const ranked = rankRoutingItineraries(alternatives, preference);
    expect(ranked[0].id).toBe(winner);
    expect(ranked).toHaveLength(3);
    expect(alternatives[0].id).toBe('lessWalking');
  });
});
