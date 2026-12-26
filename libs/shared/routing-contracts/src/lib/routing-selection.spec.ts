import { rankRoutingItineraries, type RoutingItinerary, type RoutingLeg } from './routing-contracts';
import { applyRoutingBusAlternative } from './routing-itinerary';
import {
  deduplicateRoutingItineraries,
  MAX_ROUTING_RESULTS,
  routingItineraryPattern,
  routingPreferenceUnion,
  selectDistinctRoutingItineraries,
  selectRoutingItineraries,
} from './routing-selection';

const instant = (minutes: number) => new Date(Date.UTC(2026, 9, 17, 0, minutes)).toISOString();
const place = (stopId: string) => ({
  label: stopId, stopId, parentStopId: 'merged-station',
  latitude: -23.55, longitude: -46.63,
});

function journey(id: string, arrival = 30, routeId = 'L3'): RoutingItinerary {
  const leg: RoutingLeg = {
    id: `${id}-leg`, mode: 'RAIL', from: place('se-l3'), to: place('itaquera-l3'),
    startTime: instant(0), endTime: instant(arrival),
    scheduledStartTime: instant(0), scheduledEndTime: instant(arrival),
    duration: arrival * 60, realTime: false, estimatedTimetable: true,
    routeId, routeShortName: routeId, tripId: id, directionId: '0',
    intermediateStops: [], steps: [], geometry: { points: 'physical-path', precision: 6 },
  };
  return {
    id, startTime: leg.startTime, endTime: leg.endTime, duration: leg.duration,
    transfers: 0, walkingDistance: 0, walkingDuration: 0, legs: [leg],
  };
}

function addWalk(itinerary: RoutingItinerary): RoutingItinerary {
  const walk: RoutingLeg = {
    ...itinerary.legs[0], id: `${itinerary.id}-walk`, mode: 'WALK',
    from: place('entrance-a'), to: place('se-l3'), walkKind: 'ACCESS',
    duration: 120, distance: 100, steps: [],
    routeId: undefined, routeShortName: undefined, tripId: undefined,
    geometry: { points: 'entrance-a-path', precision: 6 },
  };
  return { ...itinerary, walkingDuration: 120, walkingDistance: 100, legs: [walk, ...itinerary.legs] };
}

describe('physical journey selection', () => {
  it('preserves all three views after trimming the API payload, including ties and repeated lines', () => {
    const preferences = ['EARLIEST_ARRIVAL', 'LESS_WALKING', 'FEWER_TRANSFERS'] as const;
    const candidates = Array.from({ length: 60 }, (_, i) => {
      const item = journey(String(i), 20 + Math.floor(i / 3), 'L' + (i % 9));
      item.legs[0].geometry = { points: String(i), precision: 6 };
      item.walkingDistance = 60 - i;
      item.transfers = (i + 2) % 4;
      return item;
    });
    for (const initial of preferences) {
      const ranked = rankRoutingItineraries(candidates, initial);
      const trimmed = routingPreferenceUnion(ranked);
      expect(trimmed.length).toBeLessThanOrEqual(15);
      expect(trimmed.length).toBeGreaterThan(5);
      for (const priority of preferences) {
        expect(selectDistinctRoutingItineraries(trimmed, priority))
          .toEqual(selectRoutingItineraries(ranked, priority));
      }
    }
  });

  it('breaks tied earliest arrivals using the active walking preference', () => {
    const longer = { ...journey('longer', 20, 'L1'), walkingDistance: 900 };
    const shorter = { ...journey('shorter', 20, 'L2'), walkingDistance: 800 };
    const backups = Array.from({ length: 6 }, (_, index) =>
      journey('backup-' + index, 25 + index, 'B' + index),
    );
    const cards = selectDistinctRoutingItineraries([longer, shorter, ...backups], 'LESS_WALKING');
    expect(cards).toContain(shorter);
    expect(cards).not.toContain(longer);
  });

  it('groups repeated departures and keeps the complete earliest arrival', () => {
    const early = journey('first', 30);
    const late = journey('later', 35);
    late.startTime = instant(5);
    late.legs[0].startTime = instant(5);
    late.legs[0].scheduledStartTime = instant(5);
    expect(routingItineraryPattern(early)).toBe(routingItineraryPattern(late));
    expect(deduplicateRoutingItineraries([late, early], 'EARLIEST_ARRIVAL')).toEqual([early]);
  });

  it('groups the same walking path when departure-specific duration estimates differ', () => {
    const early = addWalk(journey('first', 30));
    const late = addWalk(journey('later', 35));
    late.legs[0].duration = 180;
    late.walkingDuration = 180;
    expect(routingItineraryPattern(early)).toBe(routingItineraryPattern(late));
    expect(deduplicateRoutingItineraries([late, early], 'EARLIEST_ARRIVAL')).toEqual([early]);
  });

  it('prefers leaving later when equivalent journeys arrive together', () => {
    const early = journey('early');
    const late = journey('late');
    late.startTime = instant(5);
    late.legs[0].startTime = instant(5);
    expect(deduplicateRoutingItineraries([early, late], 'EARLIEST_ARRIVAL')).toEqual([late]);
  });

  it.each(['stop', 'platform', 'level', 'path', 'intermediate', 'direction', 'continuation'] as const)(
    'preserves a distinct physical %s even with the same line and merged station', (difference) => {
      const first = journey('first');
      const second = journey('second');
      const leg = second.legs[0];
      switch (difference) {
        case 'stop': leg.from.stopId = 'se-l1'; break;
        case 'platform': leg.from.platform = '2'; break;
        case 'level': leg.from.level = -1; break;
        case 'path': leg.geometry = { points: 'another-path', precision: 6 }; break;
        case 'intermediate': leg.intermediateStops = [place('different-stop')]; break;
        case 'direction': leg.directionId = '1'; break;
        case 'continuation': leg.interlineWithPreviousLeg = true; break;
      }
      expect(deduplicateRoutingItineraries([first, second], 'EARLIEST_ARRIVAL')).toHaveLength(2);
    },
  );

  it.each(['exit', 'geometry', 'stairs', 'distance'] as const)(
    'preserves a distinct walking %s', (difference) => {
      const first = addWalk(journey('first'));
      const second = addWalk(journey('second'));
      const walk = second.legs[0];
      switch (difference) {
        case 'exit': walk.from.stopId = 'entrance-b'; break;
        case 'geometry': walk.geometry = { points: 'another-entrance', precision: 6 }; break;
        case 'stairs': walk.steps = [{ relativeDirection: 'STAIRS', streetName: '', distance: 5, fromLevel: 0, toLevel: 1 }]; break;
        case 'distance': walk.distance = 10; second.walkingDistance = 10; break;
      }
      expect(deduplicateRoutingItineraries([first, second], 'EARLIEST_ARRIVAL')).toHaveLength(2);
    },
  );

  it('does not hide a different route using an estimated-time or transfer penalty', () => {
    const direct = journey('direct', 30);
    const transfer = journey('via-l11', 28, 'L11');
    transfer.transfers = 1;
    expect(selectRoutingItineraries([direct, transfer], 'EARLIEST_ARRIVAL')).toEqual([transfer, direct]);
  });

  it('bounds visible choices after retaining the winner of each preference', () => {
    const choices = Array.from({ length: 9 }, (_, index) => {
      const option = journey(`option-${index}`, 20 + index, `route-${index}`);
      option.transfers = index === 8 ? 0 : 1;
      option.walkingDistance = index === 7 ? 10 : 100;
      return option;
    });
    const visible = selectRoutingItineraries(choices, 'EARLIEST_ARRIVAL');
    expect(visible).toHaveLength(MAX_ROUTING_RESULTS);
    expect(visible).toEqual(expect.arrayContaining([choices[0], choices[7], choices[8]]));
    expect(selectRoutingItineraries(choices, 'FEWER_TRANSFERS')[0]).toBe(choices[8]);
    expect(selectRoutingItineraries(choices, 'LESS_WALKING')[0]).toBe(choices[7]);
    // The backend can still retain the bounded engine set before the display cap.
    expect(deduplicateRoutingItineraries(choices, 'EARLIEST_ARRIVAL')).toHaveLength(9);
  });

  it('does not merge bus alternatives from a discarded departure', () => {
    const first = journey('first');
    first.legs[0].mode = 'BUS';
    const later = journey('later', 35);
    later.legs[0].mode = 'BUS';
    later.legs[0].busAlternatives = [{ id: 'later-only' } as never];
    const [selected] = deduplicateRoutingItineraries([first, later], 'EARLIEST_ARRIVAL');
    expect(selected).toBe(first);
    expect(selected.legs[0].busAlternatives).toBeUndefined();
  });

  it('shows a different backup line before filling cards with variants of the same line', () => {
    const sameLine = Array.from({ length: 6 }, (_, index) => {
      const option = journey(`variant-${index}`, 20 + index, 'primary-line');
      option.legs[0].mode = 'BUS';
      option.legs[0].from.stopId = `boarding-point-${index}`;
      return option;
    });
    const backup = journey('backup', 35, 'backup-line');
    backup.legs[0].mode = 'BUS';
    const visible = selectRoutingItineraries([...sameLine, backup], 'EARLIEST_ARRIVAL');
    expect(visible).toHaveLength(MAX_ROUTING_RESULTS);
    expect(visible[0]).toBe(sameLine[0]);
    expect(visible).toContain(backup);
    expect(deduplicateRoutingItineraries([...sameLine, backup], 'EARLIEST_ARRIVAL')).toHaveLength(7);
  });

  it('keeps simple direct backups alongside the fastest transferred option', () => {
    const transferred = Array.from({ length: 6 }, (_, index) => ({
      ...journey(`transfer-${index}`, 20 + index, `sequence-${index}`),
      transfers: 1,
    }));
    const direct = journey('direct', 30, 'direct-line');
    const backup = journey('direct-backup', 40, 'backup-line');
    const visible = selectRoutingItineraries([...transferred, direct, backup], 'EARLIEST_ARRIVAL');
    expect(visible[0]).toBe(transferred[0]);
    expect(visible).toEqual(expect.arrayContaining([direct, backup]));
  });

  it('leaves its inputs intact and handles an empty result', () => {
    const input = [journey('later', 35), journey('first')];
    const before = structuredClone(input);
    selectRoutingItineraries(input, 'EARLIEST_ARRIVAL');
    expect(input).toEqual(before);
    expect(selectRoutingItineraries([], 'EARLIEST_ARRIVAL')).toEqual([]);
  });
});

describe('reported suspension ranking', () => {
  it('prefers a comparable unaffected journey without changing either arrival time', () => {
    const affected = journey('affected', 30, 'L3');
    affected.legs[0].liveInfo = { checkedAt: instant(0), status: 'Paralisada', notice: 'Status consultado' };
    const unaffected = journey('unaffected', 35, 'L11');
    expect(rankRoutingItineraries([affected, unaffected], 'EARLIEST_ARRIVAL')).toEqual([unaffected, affected]);
    expect(affected.endTime).toBe(instant(30));
    expect(unaffected.endTime).toBe(instant(35));
    expect(rankRoutingItineraries([affected, journey('distant', 45, 'L12')], 'EARLIEST_ARRIVAL')[0]).toBe(affected);
  });

  it.each(['Paralisada', 'OperacaoEncerrada'])(
    'applies exactly ten minutes once per journey for %s, even on a later leg',
    (status) => {
      const affected = journey('affected');
      const info = { checkedAt: instant(0), status, notice: 'Status consultado' };
      affected.legs.push({ ...affected.legs[0], id: 'second', liveInfo: info });
      const earlier = journey('earlier');
      const later = journey('later');
      earlier.endTime = new Date(Date.parse(instant(40)) - 1000).toISOString();
      later.endTime = new Date(Date.parse(instant(40)) + 1000).toISOString();
      const candidates = Object.freeze([affected, later, earlier]);

      for (const preference of ['EARLIEST_ARRIVAL', 'FEWER_TRANSFERS', 'LESS_WALKING'] as const) {
        expect(rankRoutingItineraries(candidates, preference)).toEqual([earlier, affected, later]);
      }
      affected.legs[0].liveInfo = info;
      expect(rankRoutingItineraries(candidates, 'EARLIEST_ARRIVAL')[1]).toBe(affected);
      expect(affected.endTime).toBe(instant(30));
    },
  );

  it.each(['VelocidadeReduzida', 'OperacaoParcial', 'Desconhecida'])(
    'leaves arrival scores unchanged for %s',
    (status) => {
      const first = journey('first');
      first.legs[0].liveInfo = { checkedAt: instant(0), status, notice: 'Aviso' };
      const tied = journey('tied');
      expect(rankRoutingItineraries([first, tied], 'EARLIEST_ARRIVAL')).toEqual([first, tied]);
    },
  );

  it('retains transfer and walking preference priorities', () => {
    const affected = journey('affected', 30, 'L3');
    affected.legs[0].liveInfo = { checkedAt: instant(0), status: 'OperacaoEncerrada', notice: 'Status consultado' };
    const unaffected = { ...journey('unaffected', 35, 'L11'), transfers: 1, walkingDistance: 100 };
    expect(rankRoutingItineraries([unaffected, affected], 'FEWER_TRANSFERS')[0]).toBe(affected);
    expect(rankRoutingItineraries([unaffected, affected], 'LESS_WALKING')[0]).toBe(affected);
  });
});

describe('live context when selecting an alternative bus', () => {
  it('clears observations verified for the original service', () => {
    const original = journey('original').legs[0];
    original.mode = 'BUS';
    original.liveInfo = { checkedAt: instant(0), nextArrivalTime: instant(4), notice: 'Original service only' };
    const replacement = applyRoutingBusAlternative(original, {
      id: 'replacement', routeId: 'different-route', tripId: 'different-trip',
      startTime: instant(5), endTime: instant(35), scheduledStartTime: instant(5),
      scheduledEndTime: instant(35), duration: 1800, realTime: false, estimatedTimetable: true,
    });
    expect(replacement.liveInfo).toBeUndefined();
    expect(original.liveInfo).toBeDefined();
  });
});
