import type { RoutingItinerary, RoutingLeg, RoutingRequest } from '@metro/shared/routing-contracts';
import { predictionInstant, RoutingLiveService } from './routing-live.service';

const now = Date.parse('2026-10-19T15:00:00-03:00');
const iso = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
const place = { label: 'Ponto', latitude: -23.5, longitude: -46.6 };
const request: RoutingRequest = { origin: place, destination: place, preference: 'EARLIEST_ARRIVAL', modes: ['BUS', 'RAIL'], departureTime: iso(0) };
function leg(overrides: Partial<RoutingLeg> = {}): RoutingLeg {
  return { id: 'bus', mode: 'BUS', from: { ...place, stopId: 'sptrans_123' }, to: place,
    startTime: iso(5), endTime: iso(15), scheduledStartTime: iso(5), scheduledEndTime: iso(15),
    duration: 600, realTime: false, estimatedTimetable: true, routeId: 'sptrans_1000-10', routeShortName: '1000-10',
    headsign: 'Terminal', intermediateStops: [], steps: [], ...overrides };
}
function itinerary(transit = leg()): RoutingItinerary {
  const access = leg({ id: 'access', mode: 'WALK', startTime: iso(0), endTime: iso(2), duration: 120 });
  return { id: 'itinerary', startTime: iso(0), endTime: iso(15), duration: 900, transfers: 0, walkingDuration: 120, walkingDistance: 100, legs: [access, transit] };
}
function setup() {
  const rail = { fetchNextTrains: jest.fn().mockResolvedValue({ success: true, isApiError: false, trains: [{ destinationCode: 'VAG', arrivalTime: '15:04' }] }) };
  const status = { fetchRailStatusLines: jest.fn().mockResolvedValue(new Map()) };
  const bus = { getStopArrivals: jest.fn().mockResolvedValue({ hr: '15:00', p: { cp: 456, l: [
    { c: '1000-10', sl: 1, lt0: 'Terminal', lt1: 'Outro', vs: [{ ta: iso(0), t: '15:04' }] },
  ] } }) };
  const mapping = { getApiStopCode: jest.fn().mockResolvedValue(456) };
  const service = new RoutingLiveService(rail as never, status as never, bus as never, mapping as never);
  return { service, rail, status, bus, mapping };
}
const signal = () => new AbortController().signal;

describe('RoutingLiveService', () => {
  beforeEach(() => jest.spyOn(Date, 'now').mockReturnValue(now));
  afterEach(() => jest.restoreAllMocks());

  it('fetches cold stop predictions, uses verified mapped stop and reachable boarding, without changing scheduled timing', async () => {
    const { service, bus, mapping } = setup();
    const input = itinerary();
    const result = await service.enrich([input], request, signal());
    expect(mapping.getApiStopCode).toHaveBeenCalledWith('123');
    expect(bus.getStopArrivals).toHaveBeenCalledWith(456);
    expect(result[0].legs[1].liveInfo?.nextArrivalTime).toBe(iso(4));
    expect(result[0].legs[1].realTime).toBe(false);
    expect(result[0].legs[1].startTime).toBe(iso(5));
    expect(input.legs[1].liveInfo).toBeUndefined();
    await service.enrich([input], request, signal());
    expect(bus.getStopArrivals).toHaveBeenCalledTimes(1);
  });

  it('shares concurrent stop lookups and refreshes 30 seconds after the original consultation', async () => {
    const { service, bus } = setup();
    const read = () => service.enrich([itinerary()], request, signal());
    await Promise.all([read(), read()]);
    jest.spyOn(Date, 'now').mockReturnValue(now + 29_999);
    expect((await read())[0].legs[1].liveInfo?.checkedAt).toBe(iso(0));
    expect(bus.getStopArrivals).toHaveBeenCalledTimes(1);
    jest.spyOn(Date, 'now').mockReturnValue(now + 30_000);
    expect((await read())[0].legs[1].liveInfo?.checkedAt).toBe(iso(0.5));
    expect(bus.getStopArrivals).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['14:58', -90, true],
    ['14:57', -90, false],
    ['14:58', -91, false],
  ] as const)('checks source time %s and observation offset %s independently', async (hr, seconds, fresh) => {
    const { service, bus } = setup();
    const vehicle = { ta: iso(seconds / 60), t: '15:04' };
    const route = { c: '1000-10', sl: 1, lt0: 'Terminal', vs: [vehicle] };
    bus.getStopArrivals.mockResolvedValue({ hr, p: { cp: 456, l: [route] } });
    const [result] = await service.enrich([itinerary()], request, signal());
    expect(result.legs[1].liveInfo?.nextArrivalTime).toBe(fresh ? iso(4) : undefined);
  });

  it.each(['15:01', '18:00', undefined])('rejects unreachable, distant or position-only bus predictions (%s)', async (time) => {
    const { service, bus } = setup();
    bus.getStopArrivals.mockResolvedValue({ hr: '15:00', p: { cp: 456, l: [{ c: '1000-10', sl: 1, lt0: 'Terminal', vs: [{ ta: iso(0), t: time }] }] } });
    expect((await service.enrich([itinerary()], request, signal()))[0].legs[1].liveInfo).toBeUndefined();
  });

  it.each([
    { c: '2000-10', sl: 1, lt0: 'Terminal', ta: iso(0) },
    { c: '1000-10', sl: 2, lt0: 'Terminal', lt1: 'Outro', ta: iso(0) },
    { c: '1000-10', sl: 1, lt0: 'Terminal', ta: iso(-3) },
  ])('rejects mismatched route/direction and stale observations', async (line) => {
    const { service, bus } = setup();
    bus.getStopArrivals.mockResolvedValue({ hr: '15:00', p: { cp: 456, l: [{ ...line, vs: [{ ta: line.ta, t: '15:04' }] }] } });
    expect((await service.enrich([itinerary()], request, signal()))[0].legs[1].liveInfo).toBeUndefined();
  });

  it('matches rail line, station and explicit destination without assigning a trip', async () => {
    const { service, rail } = setup();
    const transit = leg({ mode: 'RAIL', routeShortName: 'L9', from: { ...place, stopId: 'preferred_rail:L9:HBR' }, tripTo: { ...place, stopId: 'preferred_rail:L9:VAG' } });
    const result = await service.enrich([itinerary(transit)], request, signal());
    expect(rail.fetchNextTrains).toHaveBeenCalledWith('L9', 'HBR');
    expect(result[0].legs[1].liveInfo?.nextArrivalTime).toBe(iso(4));
  });

  it('uses an explicitly normalized adjacent direction reference with a destination caveat', async () => {
    const { service, rail } = setup();
    rail.fetchNextTrains.mockResolvedValue({ success: true, isApiError: false, trains: [
      { destinationCode: 'PIN', directionReferenceCode: 'PIN', arrivalTime: '15:03' },
      { destinationCode: 'CJD', directionReferenceCode: 'CJD', arrivalTime: '15:04' },
    ] });
    const transit = leg({ mode: 'RAIL', routeShortName: 'L9',
      from: { ...place, stopId: 'preferred_rail:L9:HBR' },
      to: { ...place, stopId: 'preferred_rail:L9:SAM' },
      tripTo: { ...place, stopId: 'preferred_rail:L9:VAG' },
    });
    const result = await service.enrich([itinerary(transit)], request, signal());
    expect(result[0].legs[1].liveInfo?.nextArrivalTime).toBe(iso(4));
    expect(result[0].legs[1].liveInfo?.notice).toContain('destino final do veículo não foi confirmado');
  });

  it.each([
    { destinationCode: 'CJD', arrivalTime: '15:04' },
    { destinationCode: 'PIN', directionReferenceCode: 'PIN', arrivalTime: '15:04' },
    { destinationCode: 'SAM', directionReferenceCode: 'SAM', arrivalTime: '15:04' },
    { destinationCode: 'UNKNOWN', directionReferenceCode: 'UNKNOWN', arrivalTime: '15:04' },
  ])('rejects a true short-turn terminal, opposite, distant or unknown direction references', async (train) => {
    const { service, rail } = setup();
    rail.fetchNextTrains.mockResolvedValue({ success: true, isApiError: false, trains: [train] });
    const transit = leg({ mode: 'RAIL', routeShortName: 'L9',
      from: { ...place, stopId: 'preferred_rail:L9:HBR' },
      to: { ...place, stopId: 'preferred_rail:L9:SAM' },
      tripTo: { ...place, stopId: 'preferred_rail:L9:VAG' },
    });
    const result = await service.enrich([itinerary(transit)], request, signal());
    expect(result[0].legs[1].liveInfo).toBeUndefined();
  });

  it('shows a disruption as advisory context while retaining unknown recovery timing', async () => {
    const { service, status } = setup();
    status.fetchRailStatusLines.mockResolvedValue(new Map([[9, { statusCode: 'Paralisada', statusLabel: 'Paralisada', description: 'Aguarde.' }]]));
    const transit = leg({ mode: 'RAIL', routeShortName: 'L9', from: { ...place, stopId: 'preferred_rail:L9:HBR' } });
    const result = await service.enrich([itinerary(transit)], request, signal());
    expect(result[0].legs[1].liveInfo?.status).toBe('Paralisada');
    expect(result[0].legs[1].liveInfo?.notice).toContain('O funcionamento pode mudar');
  });

  it('applies the fetched line status beyond the prediction leg cap', async () => {
    const { service, status } = setup();
    status.fetchRailStatusLines.mockResolvedValue(new Map([[9, { statusCode: 'Paralisada', statusLabel: 'Paralisada' }]]));
    const options = Array.from({ length: 15 }, (_, index) => itinerary(leg({
      id: `rail-${index}`, mode: 'RAIL', routeShortName: 'L9',
      from: { ...place, stopId: 'preferred_rail:L9:HBR' },
    })));
    const result = await service.enrich(options, request, signal());
    expect(result.every((option) => option.legs[1].liveInfo?.status === 'Paralisada')).toBe(true);
    expect(status.fetchRailStatusLines).toHaveBeenCalledTimes(1);
  });

  it('retains a ready rail prediction within budget while optional status is pending', async () => {
    jest.useFakeTimers({ now });
    try {
      const { service, status } = setup();
      status.fetchRailStatusLines.mockReturnValue(new Promise(() => undefined));
      const transit = leg({ mode: 'RAIL', routeShortName: 'L9',
        from: { ...place, stopId: 'preferred_rail:L9:HBR' },
        tripTo: { ...place, stopId: 'preferred_rail:L9:VAG' },
      });
      const resultPromise = service.enrich([itinerary(transit)], request, signal());
      await jest.advanceTimersByTimeAsync(2_000);
      const result = await resultPromise;
      expect(result[0].legs[1].liveInfo?.nextArrivalTime).toBe(iso(4));
      expect(result[0].legs[1].liveInfo?.status).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it('retains a ready disruption within budget while optional rail prediction is pending', async () => {
    jest.useFakeTimers({ now });
    try {
      const { service, rail, status } = setup();
      rail.fetchNextTrains.mockReturnValue(new Promise(() => undefined));
      status.fetchRailStatusLines.mockResolvedValue(new Map([[9, { statusCode: 'Paralisada', statusLabel: 'Paralisada' }]]));
      const transit = leg({ mode: 'RAIL', routeShortName: 'L9',
        from: { ...place, stopId: 'preferred_rail:L9:HBR' },
        tripTo: { ...place, stopId: 'preferred_rail:L9:VAG' },
      });
      const resultPromise = service.enrich([itinerary(transit)], request, signal());
      await jest.advanceTimersByTimeAsync(2_000);
      const result = await resultPromise;
      expect(result[0].legs[1].liveInfo?.status).toBe('Paralisada');
      expect(result[0].legs[1].liveInfo?.nextArrivalTime).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([['14:59', true], ['14:58', false]])('uses the documented two-minute source-reference tolerance (%s)', async (reference, accepted) => {
    jest.spyOn(Date, 'now').mockReturnValue(now + 30_000);
    const { service, bus } = setup();
    bus.getStopArrivals.mockResolvedValue({ hr: reference, p: { cp: 456, l: [
      { c: '1000-10', sl: 1, lt0: 'Terminal', vs: [{ ta: iso(0), t: '15:04' }] },
    ] } });
    const result = await service.enrich([itinerary()], request, signal());
    expect(Boolean(result[0].legs[1].liveInfo)).toBe(accepted);
  });

  it('reserves prediction capacity for a low-walk winner beyond the first twelve legs', async () => {
    const { service, mapping } = setup();
    const candidates = Array.from({ length: 14 }, (_, index) => ({
      ...itinerary(leg({
        id: String(index),
        routeId: 'sptrans_' + index,
        from: { ...place, stopId: 'sptrans_' + (100 + index) },
      })),
      id: String(index),
      walkingDistance: 200 - index,
    }));
    const result = await service.enrich(candidates, request, signal());
    expect(mapping.getApiStopCode).toHaveBeenCalledTimes(12);
    expect(result[13].legs[1].liveInfo?.nextArrivalTime).toBe(iso(4));
  });

  it('retains imminent predictions after a slow routing search', async () => {
    const { service } = setup();
    expect((await service.enrich([itinerary()], { ...request, departureTime: iso(-3) }, signal()))[0].legs[1].liveInfo).toBeDefined();
  });

  it('can show an earlier reachable prediction at the origin stop without an access walk', async () => {
    const { service, bus } = setup();
    const option = itinerary();
    option.startTime = iso(5);
    option.legs = [option.legs[1]];
    bus.getStopArrivals.mockResolvedValue({ hr: '15:00', p: { cp: 456, l: [
      { c: '1000-10', sl: 1, lt0: 'Terminal', vs: [{ ta: iso(0), t: '15:02' }] },
    ] } });
    const result = await service.enrich([option], request, signal());
    expect(result[0].legs[0].liveInfo?.nextArrivalTime).toBe(iso(2));
    expect(result[0].legs[0].startTime).toBe(iso(5));
  });

  it('can begin initial access before the engine just-in-time walking schedule', async () => {
    const { service, bus } = setup();
    const option = itinerary();
    option.startTime = iso(3);
    option.legs[0] = { ...option.legs[0], startTime: iso(3), endTime: iso(5), duration: 120 };
    option.legs[1] = { ...option.legs[1], startTime: iso(6) };
    bus.getStopArrivals.mockResolvedValue({ hr: '15:00', p: { cp: 456, l: [
      { c: '1000-10', sl: 1, lt0: 'Terminal', vs: [{ ta: iso(0), t: '15:02' }] },
    ] } });
    const result = await service.enrich([option], request, signal());
    expect(result[0].legs[1].liveInfo?.nextArrivalTime).toBe(iso(2));
  });

  it('requires the access walk again after a delayed search even when its planned end has passed', async () => {
    const { service, bus } = setup();
    const option = itinerary();
    option.startTime = iso(-3);
    option.legs[0] = { ...option.legs[0], startTime: iso(-3), endTime: iso(-1), duration: 120 };
    option.legs[1] = { ...option.legs[1], startTime: iso(3) };
    bus.getStopArrivals.mockResolvedValue({ hr: '15:00', p: { cp: 456, l: [
      { c: '1000-10', sl: 1, lt0: 'Terminal', vs: [{ ta: iso(0), t: '15:01' }, { ta: iso(0), t: '15:04' }] },
    ] } });
    const result = await service.enrich([option], { ...request, departureTime: iso(-3) }, signal());
    expect(result[0].legs[1].liveInfo?.nextArrivalTime).toBe(iso(4));
  });

  it('adds transfer walks to the validated previous transit arrival', async () => {
    const { service, bus } = setup();
    const option = itinerary();
    option.legs[1] = { ...option.legs[1], endTime: iso(10) };
    option.legs.push(
      leg({ id: 'transfer', mode: 'WALK', startTime: iso(11), endTime: iso(13), duration: 120 }),
      leg({ id: 'second-bus', startTime: iso(15), endTime: iso(20) }),
    );
    bus.getStopArrivals.mockResolvedValue({ hr: '15:00', p: { cp: 456, l: [
      { c: '1000-10', sl: 1, lt0: 'Terminal', vs: [{ ta: iso(0), t: '15:12' }, { ta: iso(0), t: '15:14' }] },
    ] } });
    const result = await service.enrich([option], request, signal());
    expect(result[0].legs[3].liveInfo?.nextArrivalTime).toBe(iso(14));
  });

  it('does not invent downstream readiness when the scheduled first vehicle is already missed', async () => {
    const { service } = setup();
    const option = itinerary();
    option.legs[1] = { ...option.legs[1], startTime: iso(1), endTime: iso(10) };
    option.legs.push(leg({ id: 'second-bus', startTime: iso(12), endTime: iso(20) }));
    const result = await service.enrich([option], request, signal());
    expect(result[0].legs[1].liveInfo?.nextArrivalTime).toBe(iso(4));
    expect(result[0].legs[2].liveInfo).toBeUndefined();
  });

  it('does not consult live sources for future scheduled searches', async () => {
    const { service, bus, rail } = setup();
    await service.enrich([itinerary()], { ...request, departureTime: iso(60) }, signal());
    expect(bus.getStopArrivals).not.toHaveBeenCalled();
    expect(rail.fetchNextTrains).not.toHaveBeenCalled();
  });

  it('keeps journeys when live sources fail', async () => {
    const { service, bus } = setup();
    bus.getStopArrivals.mockRejectedValue(new Error('unavailable'));
    expect(await service.enrich([itinerary()], request, signal())).toEqual([itinerary()]);
  });

  it('resolves midnight and rejects invalid source clocks', () => {
    expect(predictionInstant('00:03', Date.parse('2026-10-19T23:59:00-03:00'))).toBe(Date.parse('2026-10-20T00:03:00-03:00'));
    expect(predictionInstant('25:01', now)).toBeUndefined();
  });
});
