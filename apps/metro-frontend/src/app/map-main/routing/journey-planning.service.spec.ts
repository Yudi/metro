import { provideHttpClient, withInterceptors } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { API_BASE_URL, graphqlQueryTimeoutInterceptor } from '@metro/shared/api';
import type { RoutingPlan, RoutingRequest } from '@metro/shared/routing-contracts';
import { JourneyItineraryComponent } from './journey-itinerary.component';
import { JourneyPlanningService } from './journey-planning.service';
import { JOURNEY_STORY_PLAN } from './routing.fixtures';

describe('JourneyPlanningService', () => {
  let service: JourneyPlanningService;
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([graphqlQueryTimeoutInterceptor])),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: '/api' },
      ],
    });
    service = TestBed.inject(JourneyPlanningService);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('sends the selected locations, modes, departure instant, and preference to planJourney', () => {
    const request: RoutingRequest = {
      origin: { latitude: -23.55, longitude: -46.63, label: 'Sé' },
      destination: { latitude: -23.56, longitude: -46.7, label: 'Pinheiros' },
      departureTime: '2026-10-16T15:30:00.000Z',
      modes: ['BUS', 'RAIL'],
      preference: 'EARLIEST_ARRIVAL',
    };
    let received = false;

    service.plan(request).subscribe((plan) => {
      received = true;
      expect(plan).toEqual(JOURNEY_STORY_PLAN);
    });

    const pending = http.expectOne('/api/graphql');
    expect(pending.request.method).toBe('POST');
    expect(pending.request.body.query).toContain('planJourney(request: $request)');
    expect(pending.request.body.query).toContain('busAlternatives {');
    expect(pending.request.body.variables).toEqual({ request });
    pending.flush({ data: { planJourney: JOURNEY_STORY_PLAN } });

    expect(received).toBe(true);
  });

  it('keeps slow HDD searches active past ordinary GraphQL deadlines', () => {
    jest.useFakeTimers();
    const received: RoutingPlan[] = [];
    const errors: unknown[] = [];
    try {
      service.plan({
        origin: { latitude: -23.6487101, longitude: -46.645451, label: 'Jabaquara' },
        destination: { latitude: -23.5360799, longitude: -46.4555099, label: 'Itaquera' },
        modes: ['BUS', 'RAIL'],
        preference: 'EARLIEST_ARRIVAL',
      }).subscribe({
        next: (plan) => received.push(plan),
        error: (error: unknown) => errors.push(error),
      });
      const pending = http.expectOne('/api/graphql');

      expect(pending.request.timeout).toBeUndefined();
      jest.advanceTimersByTime(300_001);
      expect(pending.cancelled).toBe(false);
      expect(errors).toEqual([]);

      pending.flush({ data: { planJourney: JOURNEY_STORY_PLAN } });
      expect(received).toEqual([JOURNEY_STORY_PLAN]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('preserves transit direction identities used to distinguish physical journeys', () => {
    const plan = JSON.parse(JSON.stringify(JOURNEY_STORY_PLAN)) as RoutingPlan;
    const leg = plan.itineraries[0].legs.find((candidate) => candidate.mode !== 'WALK');
    if (!leg) throw new Error('Story itinerary needs a transit leg');
    leg.directionId = '1';
    let received: RoutingPlan | undefined;
    service.plan({
      origin: leg.from, destination: leg.to, modes: ['BUS', 'RAIL'],
      preference: 'EARLIEST_ARRIVAL',
    }).subscribe((value) => { received = value; });
    const pending = http.expectOne('/api/graphql');
    expect(pending.request.body.query).toContain('routeId\n          directionId');
    pending.flush({ data: { planJourney: plan } });
    expect(received?.itineraries[0].legs.find((candidate) => candidate.mode !== 'WALK')?.directionId).toBe('1');
  });

  it('preserves advisory live context separately from scheduled times and realTime', () => {
    const plan = JSON.parse(JSON.stringify(JOURNEY_STORY_PLAN)) as RoutingPlan;
    const leg = plan.itineraries[0].legs.find((candidate) => candidate.mode !== 'WALK');
    if (!leg) throw new Error('Story itinerary needs a transit leg');
    leg.liveInfo = {
      checkedAt: '2026-10-19T18:00:00Z', status: 'Paralisada',
      nextArrivalTime: '2026-10-19T18:05:00Z', notice: 'Contexto atual; viagem programada sem vínculo.',
    };
    let received: RoutingPlan | undefined;
    service.plan({ origin: leg.from, destination: leg.to, modes: ['BUS', 'RAIL'], preference: 'EARLIEST_ARRIVAL' })
      .subscribe((value) => { received = value; });
    const pending = http.expectOne('/api/graphql');
    expect(pending.request.body.query).toContain('liveInfo { checkedAt status nextArrivalTime notice }');
    pending.flush({ data: { planJourney: plan } });
    const result = received?.itineraries[0].legs.find((candidate) => candidate.id === leg.id);
    expect(result?.liveInfo).toEqual(leg.liveInfo);
    expect(result?.startTime).toBe(leg.startTime);
    expect(result?.realTime).toBe(leg.realTime);
  });

  it('rejects incomplete GraphQL responses', () => {
    let failed = false;
    service.plan({
      origin: { latitude: -23.55, longitude: -46.63, label: 'Sé' },
      destination: { latitude: -23.56, longitude: -46.7, label: 'Pinheiros' },
      modes: ['RAIL'],
      preference: 'EARLIEST_ARRIVAL',
    }).subscribe({ error: () => { failed = true; } });

    http.expectOne('/api/graphql').flush({ errors: [{ message: 'Unavailable' }] });
    expect(failed).toBe(true);
  });

  it('normalizes nullable GraphQL optionals before rendering itinerary details', () => {
    const graphResponse = JSON.parse(
      JSON.stringify({ data: { planJourney: JOURNEY_STORY_PLAN } }),
    ) as Record<string, unknown>;
    const data = graphResponse['data'] as Record<string, unknown>;
    const plan = data['planJourney'] as Record<string, unknown>;
    const itineraries = plan['itineraries'] as Array<Record<string, unknown>>;
    const legs = itineraries[0]['legs'] as Array<Record<string, unknown>>;
    const busLeg = legs.find((leg) => leg['mode'] === 'BUS');
    const walkLeg = legs.find((leg) => leg['mode'] === 'WALK');
    const railLeg = legs.find((leg) => leg['mode'] === 'RAIL');
    if (!busLeg || !walkLeg || !railLeg) throw new Error('Story itinerary is incomplete');

    const from = busLeg['from'] as Record<string, unknown>;
    const to = busLeg['to'] as Record<string, unknown>;
    const busAlternative = {
      id: 'story:alternative-bus',
      routeId: 'story:alternative-route',
      tripId: 'story:alternative-trip',
      directionId: '1',
      routeShortName: '875B-10',
      routeLongName: 'Linha alternativa',
      routeColor: '31734e',
      routeTextColor: 'ffffff',
      headsign: 'Terminal alternativo',
      startTime: '2026-10-16T14:05:00-03:00',
      endTime: '2026-10-16T14:33:00-03:00',
      scheduledStartTime: '2026-10-16T14:05:00-03:00',
      scheduledEndTime: '2026-10-16T14:33:00-03:00',
      duration: 1680,
      realTime: false,
      estimatedTimetable: false,
    };
    const nullPlaceFields = {
      stopId: null,
      parentStopId: null,
      stopCode: null,
      platform: null,
      level: null,
    };
    Object.assign(from, nullPlaceFields);
    Object.assign(to, nullPlaceFields);
    Object.assign(busLeg, {
      distance: null,
      routeId: null,
      routeShortName: null,
      routeLongName: null,
      routeColor: null,
      routeTextColor: null,
      headsign: null,
      tripId: null,
      tripTo: null,
      geometry: null,
      walkKind: null,
      interlineWithPreviousLeg: null,
      railGuidance: null,
      busAlternatives: [busAlternative],
    });
    const walkSteps = walkLeg['steps'] as Array<Record<string, unknown>>;
    Object.assign(walkSteps[0], { fromLevel: null, toLevel: null });
    const guidance = railLeg['railGuidance'] as Record<string, unknown>;
    guidance['disembarkingSide'] = null;
    const suggestions = guidance['suggestions'] as Array<Record<string, unknown>>;
    suggestions[0]['targetLineCode'] = null;

    let normalized: RoutingPlan | undefined;
    service.plan({
      origin: { latitude: -23.55, longitude: -46.63, label: 'Sé' },
      destination: { latitude: -23.56, longitude: -46.7, label: 'Pinheiros' },
      modes: ['BUS', 'RAIL'],
      preference: 'EARLIEST_ARRIVAL',
    }).subscribe((value) => { normalized = value; });
    http.expectOne('/api/graphql').flush(graphResponse);

    const normalizedItinerary = normalized?.itineraries[0];
    const normalizedBus = normalizedItinerary?.legs.find((leg) => leg.mode === 'BUS');
    const normalizedWalk = normalizedItinerary?.legs.find((leg) => leg.mode === 'WALK');
    const normalizedRail = normalizedItinerary?.legs.find((leg) => leg.mode === 'RAIL');
    expect(normalizedBus?.distance).toBeUndefined();
    expect(normalizedBus?.from).not.toHaveProperty('stopId');
    expect(normalizedBus?.from).not.toHaveProperty('parentStopId');
    expect(normalizedBus?.from).not.toHaveProperty('stopCode');
    expect(normalizedBus?.from).not.toHaveProperty('level');
    expect(normalizedBus?.from).not.toHaveProperty('platform');
    expect(normalizedBus?.to).not.toHaveProperty('stopId');
    expect(normalizedBus?.to).not.toHaveProperty('parentStopId');
    expect(normalizedBus?.to).not.toHaveProperty('stopCode');
    expect(normalizedBus?.to).not.toHaveProperty('level');
    expect(normalizedBus?.to).not.toHaveProperty('platform');
    expect(normalizedBus?.routeId).toBeUndefined();
    expect(normalizedBus?.routeShortName).toBeUndefined();
    expect(normalizedBus?.routeLongName).toBeUndefined();
    expect(normalizedBus?.routeColor).toBeUndefined();
    expect(normalizedBus?.routeTextColor).toBeUndefined();
    expect(normalizedBus?.headsign).toBeUndefined();
    expect(normalizedBus?.tripId).toBeUndefined();
    expect(normalizedBus?.tripTo).toBeUndefined();
    expect(normalizedBus?.geometry).toBeUndefined();
    expect(normalizedBus?.walkKind).toBeUndefined();
    expect(normalizedBus?.interlineWithPreviousLeg).toBeUndefined();
    expect(normalizedBus?.railGuidance).toBeUndefined();
    expect(normalizedBus?.busAlternatives).toEqual([busAlternative]);
    expect(normalizedWalk?.steps[0]).not.toHaveProperty('fromLevel');
    expect(normalizedWalk?.steps[0]).not.toHaveProperty('toLevel');
    expect(normalizedRail?.railGuidance?.disembarkingSide).toBeUndefined();
    expect(normalizedRail?.railGuidance?.suggestions[0]).not.toHaveProperty('targetLineCode');

    const view = TestBed.createComponent(JourneyItineraryComponent);
    view.componentRef.setInput('itinerary', normalizedItinerary);
    view.detectChanges();
    const renderedText = (view.nativeElement as HTMLElement).textContent ?? '';
    expect(renderedText).not.toContain('nível');
    expect(renderedText).not.toContain('Distância indisponível');
    expect(renderedText).not.toContain('Desembarque pelo');
    expect(renderedText).not.toContain('null');
    expect(renderedText).toContain('875B-10');
    expect(renderedText).toContain('14:05');
    view.destroy();
  });

  it('cancels an in-flight request when its subscriber is disposed', () => {
    const subscription = service.plan({
      origin: { latitude: -23.55, longitude: -46.63, label: 'Sé' },
      destination: { latitude: -23.56, longitude: -46.7, label: 'Pinheiros' },
      modes: ['BUS'],
      preference: 'EARLIEST_ARRIVAL',
    }).subscribe();
    const pending = http.expectOne('/api/graphql');

    subscription.unsubscribe();
    expect(pending.cancelled).toBe(true);
  });
});
