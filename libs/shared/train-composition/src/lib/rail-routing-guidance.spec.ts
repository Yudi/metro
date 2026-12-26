import { describe, expect, it } from '@jest/globals';
import type { RoutingItinerary, RoutingLeg } from '@metro/shared/routing-contracts';
import type { TrainLinePlatformConfig, TrainPlatformFeature } from './train-composition.models';
import { enrichRoutingRailGuidance, getRailRoutingGuidance } from './rail-routing-guidance';

const features: TrainPlatformFeature[] = [
  { id: 'exit', type: 'exit', label: 'Saída A', anchor: { type: 'door', carPosition: 2, doorPosition: 3 } },
  { id: 'up', type: 'escalator-up', label: 'Escada de subida', anchor: { type: 'between-doors', carPosition: 3, fromDoorPosition: 2, toDoorPosition: 3 } },
  { id: 'transfer', type: 'transfer', label: 'Acesso à linha 2', anchor: { type: 'between-cars', afterCarPosition: 4 }, targetLine: { code: 'L2', name: 'Verde', color: '#007449' } },
];

function config(entries = features): TrainLinePlatformConfig {
  return {
    lineCode: 'L1', formation: { id: 'train', carCount: 6, doorsPerCar: 4 },
    stations: [{ code: 'AAA', name: 'Origem' }, { code: 'BBB', name: 'Estação de conexão' }, { code: 'CCC', name: 'Terminal' }],
    platforms: {
      BBB: [{ id: 'towards-ccc', direction: { destinationCodes: ['CCC'] }, disembarkingSide: 'left', features: entries }],
      AAA: [{ id: 'wrong-boarding-platform', direction: { destinationCodes: ['CCC'] }, features: [{ ...features[0], id: 'wrong-station' }] }],
    },
  };
}

function railLeg(overrides: Partial<RoutingLeg> = {}): RoutingLeg {
  return {
    id: 'rail', mode: 'RAIL', routeShortName: 'L1', headsign: 'Terminal',
    from: { label: 'Origem', stopCode: 'AAA', latitude: -23.5, longitude: -46.6 },
    to: { label: 'Estação de conexão', stopCode: 'BBB', latitude: -23.51, longitude: -46.61 },
    tripTo: { label: 'Terminal', stopCode: 'CCC', latitude: -23.52, longitude: -46.62 },
    startTime: '2026-10-16T12:00:00Z', endTime: '2026-10-16T12:10:00Z',
    scheduledStartTime: '2026-10-16T12:00:00Z', scheduledEndTime: '2026-10-16T12:10:00Z',
    duration: 600, realTime: false, estimatedTimetable: false, intermediateStops: [], steps: [],
    ...overrides,
  };
}

describe('rail routing guidance', () => {
  it('uses the arrival platform rather than the boarding platform', () => {
    const guidance = getRailRoutingGuidance(railLeg(), undefined, [config()]);
    expect(guidance?.stationCode).toBe('BBB');
    expect(guidance?.suggestions[0]).toMatchObject({ featureId: 'exit', carPositions: [2], doorPositions: [3], purpose: 'EXIT' });
    expect(guidance?.suggestions.some((hint) => hint.featureId === 'wrong-station')).toBe(false);
  });

  it('matches the upcoming rail transfer and retains walking legs and timing', () => {
    const leg = railLeg();
    const walk = railLeg({ id: 'walk', mode: 'WALK', duration: 420, walkKind: 'TRANSFER' });
    const next = railLeg({ id: 'next', routeShortName: 'L2', headsign: undefined, tripTo: undefined });
    const line2 = { ...config(), lineCode: 'L2' };
    const itinerary: RoutingItinerary = { id: 'trip', startTime: leg.startTime, endTime: next.endTime, duration: 1620, transfers: 1, walkingDistance: 430, walkingDuration: 420, legs: [leg, walk, next] };
    const result = enrichRoutingRailGuidance(itinerary, [config(), line2]);
    expect(result.legs[0].railGuidance?.suggestions[0]).toMatchObject({ featureId: 'transfer', carPositions: [4, 5], targetLineCode: 'L2', purpose: 'TRANSFER' });
    expect(result.legs[1]).toBe(walk);
    expect(result.duration).toBe(itinerary.duration);
    expect(result.legs[0].startTime).toBe(leg.startTime);
    expect(itinerary.legs[0].railGuidance).toBeUndefined();
  });

  it('recommends exit access before a street-level bus transfer', () => {
    expect(getRailRoutingGuidance(railLeg(), railLeg({ mode: 'BUS' }), [config()])?.suggestions[0].purpose).toBe('EXIT');
  });

  it.each(['stairs', 'escalator-up', 'escalator-down', 'escalator-both', 'elevator'] as const)(
    'treats %s as access evidence without promising a particular exit', (type) => {
      const guidance = getRailRoutingGuidance(railLeg(), undefined, [config([{ ...features[1], type }])]);
      expect(guidance?.suggestions[0].purpose).toBe('PLATFORM_ACCESS');
      expect(guidance?.notice).toContain('não foi confirmada');
    },
  );

  it.each([
    [{ type: 'before-first-car' }, [1], [], 'Antes do primeiro'],
    [{ type: 'after-last-car' }, [6], [], 'Após o último'],
    [{ type: 'car', carPosition: 4 }, [4], [], 'Carro 4'],
    [{ type: 'between-cars', afterCarPosition: 2 }, [2, 3], [], 'Entre os carros'],
    [{ type: 'between-doors', carPosition: 3, fromDoorPosition: 1, toDoorPosition: 2 }, [3], [1, 2], 'entre as portas'],
  ] as const)('preserves anchor semantics for %j', (anchor, cars, doors, label) => {
    const hint = getRailRoutingGuidance(railLeg(), undefined, [config([{ ...features[0], anchor }])])?.suggestions[0];
    expect(hint?.carPositions).toEqual(cars);
    expect(hint?.doorPositions).toEqual(doors);
    expect(hint?.positionLabel).toContain(label);
  });

  it('supports semantic exit/transfer information independently of feature type', () => {
    const access: TrainPlatformFeature = { ...features[1], routing: { purposes: ['exit', 'transfer'] } };
    expect(getRailRoutingGuidance(railLeg(), undefined, [config([access])])?.suggestions[0].purpose).toBe('EXIT');
    expect(getRailRoutingGuidance(railLeg(), railLeg({ routeShortName: 'L2' }), [config([access])])?.suggestions[0].purpose).toBe('TRANSFER');
  });

  it('skips unrelated line and station targets', () => {
    const feature: TrainPlatformFeature = { ...features[2], routing: { purposes: ['transfer'], targetLineCodes: ['L2'], targetStationCodes: ['OTHER'] } };
    expect(getRailRoutingGuidance(railLeg(), railLeg({ routeShortName: 'L2' }), [config([feature])])).toBeUndefined();
  });

  it('suppresses impossible car/door anchors and unreviewed disembarking sides', () => {
    const line = config([{ ...features[0], anchor: { type: 'door', carPosition: 20, doorPosition: 1 } }, features[1]]);
    const platform = line.platforms['BBB']?.[0];
    if (!platform) throw new Error('Missing test platform');
    const uncertain = { ...line, platforms: { BBB: [{ ...platform, directionalFactReview: { status: 'unknown' as const } }] } };
    const result = getRailRoutingGuidance(railLeg(), undefined, [uncertain]);
    expect(result?.suggestions.map((hint) => hint.featureId)).toEqual(['up']);
    expect(result?.disembarkingSide).toBeUndefined();
  });

  it('requires unambiguous line, station and destination evidence', () => {
    expect(getRailRoutingGuidance(railLeg({ routeShortName: undefined, routeId: undefined }), undefined, [config()])).toBeUndefined();
    expect(getRailRoutingGuidance(railLeg({ routeId: 'rail:L2' }), undefined, [config()])).toBeUndefined();
    expect(getRailRoutingGuidance(railLeg({ to: { label: 'Unknown', latitude: 0, longitude: 0 } }), undefined, [config()])).toBeUndefined();
    const reverse = railLeg({ tripTo: { ...railLeg().from }, headsign: 'Origem' });
    expect(getRailRoutingGuidance(reverse, undefined, [config()])).toBeUndefined();
  });

  it('does not give alighting advice for a stay-seated interline continuation', () => {
    const leg = railLeg();
    const itinerary: RoutingItinerary = { id: 'through', startTime: leg.startTime, endTime: leg.endTime, duration: 600, transfers: 0, walkingDistance: 0, walkingDuration: 0, legs: [leg, railLeg({ interlineWithPreviousLeg: true })] };
    expect(enrichRoutingRailGuidance(itinerary, [config()]).legs[0].railGuidance).toBeUndefined();
  });
});
