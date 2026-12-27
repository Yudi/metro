import { readFileSync } from 'node:fs';
import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { CityContextService } from '../../cities/city-context.service';
import { AddressSearchService } from '../components/address-search-dialog/address-search.service';
import { GeolocationService } from '@metro/shared/geolocation';
import type { RoutingPlan } from '@metro/shared/routing-contracts';
import { API_BASE_URL } from '@metro/shared/api';
import { Observable, of } from 'rxjs';
import { JourneyPlannerComponent } from './journey-planner.component';
import { JourneyPlanningService } from './journey-planning.service';
import { JourneyRouteLayerService } from './journey-route-layer.service';
import { MapPanelService } from '../components/map/map-panel/map-panel.service';
import { AnalyticsService } from '../../shared/services/analytics.service';
import {
  JOURNEY_STORY_ADDRESSES,
  JOURNEY_STORY_DESTINATION,
  JOURNEY_STORY_LINE_SEQUENCE_PLAN,
  JOURNEY_STORY_ORIGIN,
  JOURNEY_STORY_PLAN,
} from './routing.fixtures';

const routingLiveReplayPath = process.env['ROUTING_LIVE_REPLAY_PATH'];
const routingLiveReplayIt = routingLiveReplayPath ? it : it.skip;

const CONDO_REPLAY_CASES = [
  {
    label: '21:48 access tradeoff',
    reportName: 'Condomínio On Paulista → Pao com carne: 21:48 access tradeoff',
  },
  {
    label: '22:19 missed-bus backup',
    reportName: 'Condomínio On Paulista → Pao com carne: 22:19 missed-bus backup',
  },
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readCondoReplayPlan(path: string, replayName: string): Record<string, unknown> {
  const report: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isRecord(report) || !Array.isArray(report['journeys'])) {
    throw new Error('Routing replay report has no journeys array');
  }
  const journey = report['journeys'].find((candidate: unknown) =>
    isRecord(candidate) && candidate['name'] === replayName,
  );
  if (!isRecord(journey) || !isRecord(journey['fullPlan'])) {
    throw new Error(`Routing replay has no full plan for ${replayName}`);
  }
  const fullPlan = journey['fullPlan'];
  if (fullPlan['status'] !== 'OK' || !Array.isArray(fullPlan['itineraries'])) {
    throw new Error(`Routing replay plan is not a successful plan for ${replayName}`);
  }
  return fullPlan;
}

describe('JourneyPlannerComponent', () => {
  let fixture: ComponentFixture<JourneyPlannerComponent>;
  let teardown: jest.Mock;
  let plan: jest.Mock;
  let searchAddress: jest.Mock;
  let requestLocation: jest.Mock;
  let setSnap: jest.Mock;
  let showItinerary: jest.Mock;
  let track: jest.Mock;

  beforeEach(async () => {
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-16T16:59:00Z'));
    teardown = jest.fn();
    plan = jest.fn(() => new Observable<RoutingPlan>(() => teardown));
    searchAddress = jest.fn(() => of(JOURNEY_STORY_ADDRESSES));
    showItinerary = jest.fn();
    requestLocation = jest.fn(async () => null);
    setSnap = jest.fn();
    track = jest.fn();

    await TestBed.configureTestingModule({
      imports: [JourneyPlannerComponent],
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: API_BASE_URL, useValue: '/api' },
        {
          provide: CityContextService,
          useValue: {
            city: () => ({
              map: { center: { latitude: -23.55, longitude: -46.63 } },
              searchPriorityCities: [],
            }),
          },
        },
        { provide: AddressSearchService, useValue: { search: searchAddress } },
        {
          provide: GeolocationService,
          useValue: {
            location: () => null,
            permission: () => 'prompt',
            requestLocation,
          },
        },
        { provide: JourneyPlanningService, useValue: { plan } },
        { provide: AnalyticsService, useValue: { track } },
        { provide: MapPanelService, useValue: { setSnap } },
        {
          provide: JourneyRouteLayerService,
          useValue: { clear: jest.fn(), showItinerary },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(JourneyPlannerComponent);
    fixture.detectChanges();
  });

  afterEach(() => { fixture.destroy(); jest.restoreAllMocks(); });

  it('shows operation warnings in route choices and their accessible names', () => {
    const component = fixture.componentInstance;
    const result: RoutingPlan = {
      ...JOURNEY_STORY_PLAN,
      itineraries: JOURNEY_STORY_PLAN.itineraries.map((itinerary) => ({
        ...itinerary,
        legs: itinerary.legs.map((leg) => ({ ...leg })),
      })),
    };
    const rail = result.itineraries[0].legs.find((leg) => leg.mode === 'RAIL');
    if (!rail) throw new Error('Missing rail fixture');
    rail.liveInfo = {
      checkedAt: result.generatedAt,
      status: 'Paralisada',
      notice: 'Paralisação informada nesta linha.',
    };
    component.plan.set(result);
    fixture.detectChanges();
    const warning: HTMLElement = fixture.nativeElement.querySelector('.itinerary-option__warning');
    expect(warning.textContent).toContain('Paralisação informada');
    expect(warning.closest('button')?.getAttribute('aria-label')).toContain('Paralisação informada');
    expect(component.orderedItineraries()[0].id).toBe(result.itineraries[1].id);
  });

  it('keeps waiting slack but expires when access can no longer reach boarding', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-16T17:00:00Z'));
    jest.spyOn(Date, 'now').mockImplementation(() => new Date().getTime());
    fixture.destroy();
    fixture = TestBed.createComponent(JourneyPlannerComponent);
    fixture.detectChanges();
    const component = fixture.componentInstance;
    component.originControl.setValue(JOURNEY_STORY_ORIGIN);
    component.destinationControl.setValue(JOURNEY_STORY_DESTINATION);
    plan.mockReturnValue(of(JOURNEY_STORY_PLAN));
    component.submitRoutes();
    fixture.detectChanges();
    // Walking starts at 14:00, boarding at 14:04, with two minutes of access.
    expect(component.isPlanStale()).toBe(false);
    expect(fixture.nativeElement.querySelector('.journey-form').hidden).toBe(true);
    expect(fixture.nativeElement.querySelector('.journey-summary button[aria-label="Editar viagem"]')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.journey-results').getAttribute('aria-live')).toBeNull();
    jest.advanceTimersByTime(121_000);
    fixture.detectChanges();
    expect(component.isPlanStale()).toBe(true);
    expect(fixture.nativeElement.querySelector('.journey-stale').textContent).toContain('Atualizar para sair agora');
    expect(component.plan()).toBe(JOURNEY_STORY_PLAN);
    expect(component.originControl.value).toEqual(JOURNEY_STORY_ORIGIN);
    fixture.destroy();
    fixture = TestBed.createComponent(JourneyPlannerComponent);
    fixture.detectChanges();
    expect(fixture.componentInstance.isPlanStale()).toBe(true);
    expect(fixture.nativeElement.querySelector('.journey-stale')).not.toBeNull();
    jest.useRealTimers();
  });

  it('clears a missed departure on the map while the planner is closed', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-16T17:00:00Z'));
    try {
      jest.spyOn(Date, 'now').mockImplementation(() => new Date().getTime());
      const component = fixture.componentInstance;
      component.originControl.setValue(JOURNEY_STORY_ORIGIN);
      component.destinationControl.setValue(JOURNEY_STORY_DESTINATION);
      plan.mockReturnValue(of(JOURNEY_STORY_PLAN));
      component.submitRoutes();
      fixture.detectChanges();
      expect(showItinerary).toHaveBeenCalled();
      const clear = TestBed.inject(JourneyRouteLayerService).clear as jest.Mock;
      clear.mockClear();
      fixture.destroy();
      jest.advanceTimersByTime(90_000);
      TestBed.tick();
      expect(clear).not.toHaveBeenCalled();
      jest.advanceTimersByTime(31_000);
      TestBed.tick();
      expect(clear).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('expires a walking-only NOW plan by age without treating its start as missed boarding', () => {
    const component = fixture.componentInstance;
    const source = JOURNEY_STORY_PLAN.itineraries[0];
    const walking = { ...source, legs: source.legs.filter((leg) => leg.mode === 'WALK') };
    component.plan.set({ ...JOURNEY_STORY_PLAN, itineraries: [walking] });
    component.selectedItineraryId.set(walking.id);
    component.requestedDepartureTime.set('2026-10-16T16:58:00Z');
    expect(component.isPlanStale()).toBe(false);
    component.requestedDepartureTime.set('2026-10-16T16:53:00Z');
    expect(component.isPlanStale()).toBe(true);
  });

  it('marks an already missed NOW response stale and leaves scheduled history intact', () => {
    const component = fixture.componentInstance;
    component.originControl.setValue(JOURNEY_STORY_ORIGIN);
    component.destinationControl.setValue(JOURNEY_STORY_DESTINATION);
    jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-10-16T18:00:00Z'));
    plan.mockReturnValue(of(JOURNEY_STORY_PLAN));
    component.submitRoutes();
    fixture.detectChanges();
    expect(component.isPlanStale()).toBe(true);
    expect(showItinerary).not.toHaveBeenCalled();
    component.departureMode.set('SCHEDULED');
    fixture.detectChanges();
    expect(component.isPlanStale()).toBe(false);
    component.editJourney();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.journey-form').hidden).toBe(false);
  });

  it('preserves the selected journey and inputs when the panel is recreated', () => {
    const component = fixture.componentInstance;
    component.originControl.setValue(JOURNEY_STORY_ORIGIN);
    component.destinationControl.setValue(JOURNEY_STORY_DESTINATION);
    component.plan.set(JOURNEY_STORY_PLAN);
    component.hasSearched.set(true);
    component.setPreference('LESS_WALKING');
    component.selectItinerary(JOURNEY_STORY_PLAN.itineraries[0]);
    const bus = JOURNEY_STORY_PLAN.itineraries[0].legs.find((leg) => leg.busAlternatives?.length);
    if (!bus?.busAlternatives?.[0]) throw new Error('Story needs a bus choice');
    component.selectBusAlternative({ legId: bus.id, alternativeId: bus.busAlternatives[0].id });
    const selected = component.selectedItinerary();
    const clear = TestBed.inject(JourneyRouteLayerService).clear as jest.Mock;
    const previousClears = clear.mock.calls.length;

    fixture.destroy();
    expect(clear).toHaveBeenCalledTimes(previousClears);
    fixture = TestBed.createComponent(JourneyPlannerComponent);
    fixture.detectChanges();

    expect(fixture.componentInstance.originControl.value).toEqual(JOURNEY_STORY_ORIGIN);
    expect(fixture.componentInstance.destinationControl.value).toEqual(JOURNEY_STORY_DESTINATION);
    expect(fixture.componentInstance.preference()).toBe('LESS_WALKING');
    expect(fixture.componentInstance.selectedItinerary()).toEqual(selected);

    fixture.componentInstance.clearJourney();
    fixture.detectChanges();
    expect(fixture.componentInstance.originControl.value).toBe('');
    expect(fixture.componentInstance.destinationControl.value).toBe('');
    expect(fixture.componentInstance.plan()).toBeNull();
    expect(clear).toHaveBeenCalled();
  });

  it('offers cancellation without changing the entered trip', () => {
    const component = fixture.componentInstance;
    component.originControl.setValue(JOURNEY_STORY_ORIGIN);
    component.destinationControl.setValue(JOURNEY_STORY_DESTINATION);
    component.submitRoutes();
    fixture.detectChanges();
    const cancel = (Array.from(fixture.nativeElement.querySelectorAll('button')) as HTMLButtonElement[])
      .find((button) => button.textContent?.includes('Cancelar busca'));
    expect(cancel).toBeDefined();
    cancel?.click();
    fixture.detectChanges();

    expect(teardown).toHaveBeenCalledTimes(1);
    expect(component.isSearching()).toBe(false);
    expect(component.originControl.value).toEqual(JOURNEY_STORY_ORIGIN);
    expect(component.destinationControl.value).toEqual(JOURNEY_STORY_DESTINATION);
    expect(fixture.nativeElement.textContent).toContain('Busca cancelada');
    expect(track.mock.calls.map(([event]) => event)).toEqual(['map-journey-search-started']);
  });

  it('explains a slow search and stops that feedback when cancelled', () => {
    jest.useFakeTimers();
    try {
      const component = fixture.componentInstance;
      component.originControl.setValue(JOURNEY_STORY_ORIGIN);
      component.destinationControl.setValue(JOURNEY_STORY_DESTINATION);
      component.submitRoutes();
      jest.advanceTimersByTime(10_000);
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('demorando mais que o habitual');
      component.cancelSearch();
      fixture.detectChanges();
      expect(component.isSlowSearch()).toBe(false);
      expect(fixture.nativeElement.querySelector('.journey-loading')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it.each(['OK', 'NO_ROUTES'] as const)('shows completeness warnings before %s results', (status) => {
    const component = fixture.componentInstance;
    component.plan.set({
      ...JOURNEY_STORY_PLAN,
      status,
      itineraries: status === 'OK' ? JOURNEY_STORY_PLAN.itineraries : [],
      warnings: ['Não foi possível buscar todas as alternativas de transporte.'],
    });
    fixture.detectChanges();
    const warning = fixture.nativeElement.querySelector('.journey-warnings') as HTMLElement;
    const result = fixture.nativeElement.querySelector('.journey-results, .journey-empty') as HTMLElement;
    expect(warning.textContent).toContain('Não foi possível buscar todas as alternativas');
    expect(warning.compareDocumentPosition(result) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('includes the next service day in route cards and accessible names', () => {
    const component = fixture.componentInstance;
    component.plan.set(JOURNEY_STORY_PLAN);
    component.requestedDepartureTime.set('2026-10-15T23:00:00-03:00');
    fixture.detectChanges();
    const option = fixture.nativeElement.querySelector('.itinerary-option') as HTMLButtonElement;
    expect(option.textContent).toContain('(+1)');
    expect(option.getAttribute('aria-label')).toContain('(+1)');
  });

  it('cancels a pending journey plan when route-defining controls change', () => {
    const component = fixture.componentInstance;
    component.originControl.setValue(JOURNEY_STORY_ORIGIN, { emitEvent: false });
    component.setOriginSelection(JOURNEY_STORY_ORIGIN);
    component.destinationControl.setValue(JOURNEY_STORY_DESTINATION, {
      emitEvent: false,
    });
    component.setDestinationSelection(JOURNEY_STORY_DESTINATION);

    component.submitRoutes();
    expect(plan).toHaveBeenCalledTimes(1);
    expect(component.isSearching()).toBe(true);

    component.toggleMode('BUS');

    expect(teardown).toHaveBeenCalledTimes(1);
    expect(component.isSearching()).toBe(false);
    expect(component.plan()).toBeNull();
  });

  it('requests the device location only after the explicit origin action', async () => {
    expect(requestLocation).not.toHaveBeenCalled();

    await fixture.componentInstance.useCurrentLocation();

    expect(requestLocation).toHaveBeenCalledTimes(1);
  });

  it('defaults to NOW at submit time instead of reusing a stale panel-open timestamp', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-16T15:00:00.000Z'));
    const component = fixture.componentInstance;
    component.originControl.setValue(JOURNEY_STORY_ORIGIN, { emitEvent: false });
    component.setOriginSelection(JOURNEY_STORY_ORIGIN);
    component.destinationControl.setValue(JOURNEY_STORY_DESTINATION, {
      emitEvent: false,
    });
    component.setDestinationSelection(JOURNEY_STORY_DESTINATION);

    jest.advanceTimersByTime(5 * 60_000);
    component.submitRoutes();

    expect(plan.mock.calls[0][0].departureTime).toBeUndefined();
    expect(plan.mock.calls[0][0].preference).toBe('EARLIEST_ARRIVAL');
    jest.useRealTimers();
  });

  it('converts a changed São Paulo departure time to the matching UTC instant', () => {
    jest.useFakeTimers().setSystemTime(new Date('2026-10-16T15:00:00.000Z'));
    const component = fixture.componentInstance;
    component.originControl.setValue(JOURNEY_STORY_ORIGIN, { emitEvent: false });
    component.setOriginSelection(JOURNEY_STORY_ORIGIN);
    component.destinationControl.setValue(JOURNEY_STORY_DESTINATION, {
      emitEvent: false,
    });
    component.setDestinationSelection(JOURNEY_STORY_DESTINATION);
    component.setDepartureMode('SCHEDULED');
    component.departureControl.setValue('2026-10-16T12:30');

    component.submitRoutes();

    expect(plan.mock.calls[0][0].departureTime).toBe(
      '2026-10-16T15:30:00.000Z',
    );
    jest.useRealTimers();
  });

  it('defaults to now and only reveals the scheduled-time field when chosen', () => {
    const component = fixture.componentInstance;
    const departureButton = () =>
      fixture.nativeElement.querySelector('.departure-menu-button') as HTMLButtonElement;

    expect(departureButton().textContent).toContain('Saída agora');
    expect(fixture.nativeElement.querySelector('.departure-field')).toBeNull();

    component.setDepartureMode('SCHEDULED');
    fixture.detectChanges();

    expect(departureButton().textContent).not.toContain('Saída agora');
    expect(fixture.nativeElement.querySelector('.departure-field')).not.toBeNull();
  });

  it('reveals the departure error when refreshing a past scheduled journey', () => {
    const component = fixture.componentInstance;
    component.originControl.setValue(JOURNEY_STORY_ORIGIN);
    component.destinationControl.setValue(JOURNEY_STORY_DESTINATION);
    component.setDepartureMode('SCHEDULED');
    component.departureControl.setValue('2000-01-01T12:00');
    component.plan.set(JOURNEY_STORY_PLAN);
    fixture.detectChanges();

    fixture.nativeElement.querySelector('.journey-summary [aria-label="Atualizar rotas"]').click();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.journey-form').hidden).toBe(false);
    expect(fixture.nativeElement.querySelector('.journey-error').textContent).toContain('Escolha um horário');
    expect(plan).not.toHaveBeenCalled();
  });

  it('reorders the returned alternatives locally when the preference changes', () => {
    plan.mockReturnValue(of(JOURNEY_STORY_PLAN));
    const component = fixture.componentInstance;
    component.originControl.setValue(JOURNEY_STORY_ORIGIN, { emitEvent: false });
    component.setOriginSelection(JOURNEY_STORY_ORIGIN);
    component.destinationControl.setValue(JOURNEY_STORY_DESTINATION, {
      emitEvent: false,
    });
    component.setDestinationSelection(JOURNEY_STORY_DESTINATION);

    component.submitRoutes();
    expect(component.selectedItineraryId()).toBe('story:fastest');

    component.setPreference('LESS_WALKING');

    expect(plan).toHaveBeenCalledTimes(1);
    expect(component.selectedItineraryId()).toBe('story:less-walking');
  });

  it('deduplicates repeated departures for the same physical journey', () => {
    const component = fixture.componentInstance;
    const earliest = JOURNEY_STORY_PLAN.itineraries[0];
    const laterDeparture = {
      ...earliest,
      id: 'story:fastest-later-departure',
      startTime: '2026-10-16T14:05:00-03:00',
      endTime: '2026-10-16T15:09:00-03:00',
      legs: earliest.legs.map((leg) => 'tripId' in leg
        ? { ...leg, tripId: `later:${leg.tripId}` }
        : leg),
    };
    component.plan.set({
      ...JOURNEY_STORY_PLAN,
      itineraries: [laterDeparture, earliest],
    });

    expect(component.orderedItineraries()).toHaveLength(1);
    expect(component.orderedItineraries()[0].id).toBe(earliest.id);
  });

  it('keeps the best alternatives for each preference within the five-result cap', () => {
    const component = fixture.componentInstance;
    const source = JOURNEY_STORY_PLAN.itineraries[0];
    const candidates = Array.from({ length: 9 }, (_, index) => ({
      ...source,
      id: `candidate:${index}`,
      endTime: new Date(Date.UTC(2026, 9, 16, 15, index)).toISOString(),
      transfers: index === 1 ? 0 : index === 8 ? 1 : 3,
      walkingDuration: index === 8 ? 10 : 180 + index,
      walkingDistance: index === 8 ? 10 : 180 + index,
      legs: source.legs.map((leg) => leg.mode === 'BUS'
        ? {
            ...leg,
            routeId: `candidate:route:${index}`,
            routeShortName: `R${index}`,
            intermediateStops: leg.intermediateStops.length > 0
              ? leg.intermediateStops.map((stop) => ({
                  ...stop,
                  stopId: `candidate:stop:${index}`,
                  label: `Parada alternativa ${index}`,
                }))
              : [{
                  ...leg.to,
                  stopId: `candidate:stop:${index}`,
                  label: `Parada alternativa ${index}`,
                }],
          }
        : leg),
    }));
    const candidatePlan = {
      ...JOURNEY_STORY_PLAN,
      itineraries: candidates,
    };
    plan.mockReturnValue(of(candidatePlan));
    component.originControl.setValue(JOURNEY_STORY_ORIGIN, { emitEvent: false });
    component.setOriginSelection(JOURNEY_STORY_ORIGIN);
    component.destinationControl.setValue(JOURNEY_STORY_DESTINATION, {
      emitEvent: false,
    });
    component.setDestinationSelection(JOURNEY_STORY_DESTINATION);
    component.submitRoutes();

    expect(component.selectedItineraryId()).toBe('candidate:0');
    expect(component.orderedItineraries()).toHaveLength(5);
    expect(component.orderedItineraries()[0].id).toBe('candidate:0');

    component.setPreference('LESS_WALKING');

    expect(component.orderedItineraries()).toHaveLength(5);
    expect(component.selectedItineraryId()).toBe('candidate:8');
    expect(component.orderedItineraries().map((item) => item.id)).toEqual(
      expect.arrayContaining(['candidate:0', 'candidate:1', 'candidate:8']),
    );

    component.setPreference('FEWER_TRANSFERS');
    expect(component.selectedItineraryId()).toBe('candidate:1');
    expect(component.orderedItineraries().map((item) => item.id)).toContain('candidate:8');
  });

  it('shows line sequences and includes route and trip facts in the accessible label', () => {
    const component = fixture.componentInstance;
    component.plan.set(JOURNEY_STORY_LINE_SEQUENCE_PLAN);
    fixture.detectChanges();

    const options = Array.from(
      fixture.nativeElement.querySelectorAll('.itinerary-option'),
    ) as HTMLButtonElement[];
    expect(options).toHaveLength(3);

    const directLine = options.find((option) =>
      option.getAttribute('aria-label')?.includes('linha L3;'),
    );
    expect(directLine?.querySelector('.itinerary-option__sequence')?.textContent)
      .toContain('L3');
    expect(directLine?.querySelector<HTMLElement>('.line-badge')?.style.backgroundColor)
      .toBe('rgb(219, 25, 56)');
    expect(directLine?.querySelectorAll('.itinerary-option__sequence-arrow'))
      .toHaveLength(0);
    expect(directLine?.getAttribute('aria-label')).toContain('14:00 a 14:28');
    expect(directLine?.getAttribute('aria-label')).toContain('0 baldeações');
    expect(directLine?.getAttribute('aria-label')).toContain('0 m a pé');

    const twoLines = options.find((option) =>
      option.getAttribute('aria-label')?.includes('linha L3, caminhada, linha L11;'),
    );
    expect(twoLines?.querySelector('.itinerary-option__sequence')?.textContent)
      .toContain('L3');
    expect(twoLines?.querySelector('.itinerary-option__sequence')?.textContent)
      .toContain('L11');
    expect(twoLines?.querySelector('.itinerary-option__sequence-arrow')?.textContent)
      .toContain('arrow_forward');
    expect(twoLines?.querySelector('.itinerary-option__sequence-walk')?.textContent)
      .toContain('directions_walk');
    const twoLineSegments = Array.from(
      twoLines?.querySelectorAll('.itinerary-option__sequence-segment') ?? [],
    );
    expect(twoLineSegments).toHaveLength(3);
    expect(twoLineSegments[0].querySelector('.itinerary-option__sequence-arrow')).toBeNull();
    expect(twoLineSegments[1].querySelector('.itinerary-option__sequence-arrow')).not.toBeNull();
    expect(twoLineSegments[1].querySelector('.itinerary-option__sequence-walk')).not.toBeNull();
    expect(twoLineSegments[2].querySelector('.itinerary-option__sequence-arrow')).not.toBeNull();
    expect(twoLineSegments[2].querySelector('.itinerary-option__sequence-label')?.textContent)
      .toBe('L11');
    expect(twoLines?.getAttribute('aria-label')).toContain('14:00 a 14:27');
    expect(twoLines?.getAttribute('aria-label')).toContain('1 baldeação');
    expect(twoLines?.getAttribute('aria-label')).toContain('120 m a pé');
    expect(twoLines?.getAttribute('aria-label')).toContain('horário estimado');
    expect(twoLines?.querySelector('.itinerary-option__facts')?.textContent)
      .toContain('Horário estimado');
    expect(directLine?.querySelector('.itinerary-option__facts')?.textContent)
      .not.toContain('Horário estimado');

    const fourBuses = options.find((option) =>
      option.getAttribute('aria-label')?.includes('linha 701U-10'),
    );
    expect(
      Array.from(fourBuses?.querySelectorAll('.itinerary-option__sequence-label') ?? [])
        .map((label) => label.textContent?.trim()),
    ).toEqual(['701U-10', '875A-10', '2033-10', '607A-10']);
    const busBadges = fourBuses?.querySelectorAll<HTMLElement>('.line-badge') ?? [];
    expect(Array.from(busBadges, (badge) => badge.style.backgroundColor)).toEqual([
      'rgb(0, 47, 108)', 'rgb(0, 119, 170)', 'rgb(0, 47, 108)', 'rgb(0, 119, 170)',
    ]);
    const fourBusSegments = Array.from(
      fourBuses?.querySelectorAll('.itinerary-option__sequence-segment') ?? [],
    );
    expect(fourBusSegments).toHaveLength(4);
    expect(fourBusSegments[0].querySelector('.itinerary-option__sequence-arrow')).toBeNull();
    for (const segment of fourBusSegments.slice(1)) {
      expect(segment.querySelector('.itinerary-option__sequence-arrow')).not.toBeNull();
      expect(segment.querySelector('.itinerary-option__sequence-label')).not.toBeNull();
    }
    expect(fourBuses?.getAttribute('aria-label')).toContain('linha 607A-10');

    const walkingLeg = JOURNEY_STORY_PLAN.itineraries[0].legs.find(
      (leg) => leg.mode === 'WALK',
    );
    if (!walkingLeg) throw new Error('The story itinerary needs a walking leg');
    component.plan.set({
      ...JOURNEY_STORY_LINE_SEQUENCE_PLAN,
      itineraries: [{
        ...JOURNEY_STORY_PLAN.itineraries[0],
        id: 'story:walking-only',
        transfers: 0,
        legs: [walkingLeg],
      }],
    });
    fixture.detectChanges();
    const walkingOnly = fixture.nativeElement.querySelector(
      '.itinerary-option',
    ) as HTMLButtonElement;
    expect(walkingOnly.querySelector('.itinerary-option__sequence')?.textContent?.trim())
      .toBe('A pé');
    expect(walkingOnly.getAttribute('aria-label')).toContain('a pé');
  });

  routingLiveReplayIt.each(CONDO_REPLAY_CASES)(
    'replays the $label Condo plan through GraphQL normalization and keeps both direct bus options selectable',
    async ({ reportName }) => {
      if (!routingLiveReplayPath) {
        throw new Error('ROUTING_LIVE_REPLAY_PATH must be set for this test');
      }
      const fullPlan = readCondoReplayPlan(routingLiveReplayPath, reportName);
      const livePlanningService = TestBed.runInInjectionContext(
        () => new JourneyPlanningService(),
      );
      plan.mockImplementation((request) => livePlanningService.plan(request));

      const http = TestBed.inject(HttpTestingController);
      const component = fixture.componentInstance;
      const origin = {
        label: 'Condomínio On Paulista, Viaduto Santa Generosa, 10',
        latitude: -23.5760443,
        longitude: -46.6417828,
      };
      const destination = {
        label: 'Pao com carne, Rua Joaquim Floriano',
        latitude: -23.5849541,
        longitude: -46.6757294,
      };
      component.originControl.setValue(origin, { emitEvent: false });
      component.setOriginSelection(origin);
      component.destinationControl.setValue(destination, { emitEvent: false });
      component.setDestinationSelection(destination);
      component.submitRoutes();

      const pending = http.expectOne('/api/graphql');
      expect(pending.request.method).toBe('POST');
      const requestBody: unknown = pending.request.body;
      if (!isRecord(requestBody) || !isRecord(requestBody['variables'])) {
        throw new Error('Journey planning request has no GraphQL variables');
      }
      expect(requestBody['variables']['request']).toMatchObject({
        origin,
        destination,
        modes: ['BUS', 'RAIL'],
        preference: 'EARLIEST_ARRIVAL',
      });
      pending.flush({ data: { planJourney: fullPlan } });
      fixture.detectChanges();
      await fixture.whenStable();

      const normalizedPlan = component.plan();
      expect(normalizedPlan?.status).toBe('OK');
      const directItineraryFor = (line: string) => normalizedPlan?.itineraries.find((option) =>
        option.transfers === 0 &&
        option.legs.filter((leg) => leg.mode !== 'WALK').length === 1 &&
        option.legs.some((leg) => leg.mode === 'BUS' && leg.routeShortName === line),
      );
      const direct6412 = directItineraryFor('6412-10');
      const direct477A = directItineraryFor('477A-10');
      expect(direct6412).toBeDefined();
      expect(direct477A).toBeDefined();
      if (!direct6412 || !direct477A) return;

      const optionForLine = (line: string) => {
        const options = Array.from(
          fixture.nativeElement.querySelectorAll('.itinerary-option'),
        ) as HTMLButtonElement[];
        return options.find((option) => {
          const labels = option.querySelectorAll('.itinerary-option__sequence-label');
          return labels.length === 1 && labels[0].textContent?.trim() === line;
        });
      };
      const button6412 = optionForLine('6412-10');
      const button477A = optionForLine('477A-10');
      expect(button6412).toBeDefined();
      expect(button477A).toBeDefined();
      if (!button6412 || !button477A) return;

      showItinerary.mockClear();
      button6412.click();
      fixture.detectChanges();
      expect(button6412.getAttribute('aria-pressed')).toBe('true');
      expect(component.selectedItineraryId()).toBe(direct6412.id);
      expect(showItinerary).toHaveBeenLastCalledWith(expect.objectContaining({
        id: direct6412.id,
        legs: expect.arrayContaining([expect.objectContaining({ routeShortName: '6412-10' })]),
      }));

      button477A.click();
      fixture.detectChanges();
      expect(button477A.getAttribute('aria-pressed')).toBe('true');
      expect(component.selectedItineraryId()).toBe(direct477A.id);
      expect(showItinerary).toHaveBeenLastCalledWith(expect.objectContaining({
        id: direct477A.id,
        legs: expect.arrayContaining([expect.objectContaining({ routeShortName: '477A-10' })]),
      }));
      http.verify();
    },
  );

  it('shows same-line transfers and collapses only explicit interline continuations', () => {
    const component = fixture.componentInstance;
    const directLine = JOURNEY_STORY_LINE_SEQUENCE_PLAN.itineraries.find(
      (itinerary) => itinerary.id === 'story:line-l3-direct',
    );
    const firstLeg = directLine?.legs.find((leg) => leg.mode === 'RAIL');
    if (!directLine || !firstLeg) {
      throw new Error('The line sequence fixture needs its direct L3 rail leg');
    }

    const secondVehicle = {
      ...firstLeg,
      id: 'story:l3-second-vehicle',
      tripId: 'story:l3-second-vehicle-trip',
      startTime: '2026-10-16T14:28:00-03:00',
      endTime: '2026-10-16T14:56:00-03:00',
      scheduledStartTime: '2026-10-16T14:28:00-03:00',
      scheduledEndTime: '2026-10-16T14:56:00-03:00',
      interlineWithPreviousLeg: false,
    };
    const sameLineTransfer = {
      ...directLine,
      id: 'story:same-line-transfer',
      endTime: '2026-10-16T14:56:00-03:00',
      duration: 3_360,
      transfers: 1,
      legs: [firstLeg, secondVehicle],
    };
    component.plan.set({
      ...JOURNEY_STORY_LINE_SEQUENCE_PLAN,
      itineraries: [sameLineTransfer],
    });
    fixture.detectChanges();

    let option = fixture.nativeElement.querySelector('.itinerary-option') as HTMLButtonElement;
    expect(
      Array.from(option.querySelectorAll('.itinerary-option__sequence-label'))
        .map((label) => label.textContent?.trim()),
    ).toEqual(['L3', 'L3']);
    expect(option.querySelectorAll('.itinerary-option__sequence-arrow')).toHaveLength(1);
    expect(option.getAttribute('aria-label')).toContain('linha L3, linha L3');
    expect(option.getAttribute('aria-label')).toContain('1 baldeação');

    const interlineContinuation = {
      ...sameLineTransfer,
      id: 'story:l3-interline-continuation',
      endTime: directLine.endTime,
      duration: directLine.duration,
      transfers: 0,
      legs: [firstLeg, { ...secondVehicle, interlineWithPreviousLeg: true }],
    };
    component.plan.set({
      ...JOURNEY_STORY_LINE_SEQUENCE_PLAN,
      itineraries: [interlineContinuation],
    });
    fixture.detectChanges();
    option = fixture.nativeElement.querySelector('.itinerary-option') as HTMLButtonElement;

    expect(
      Array.from(option.querySelectorAll('.itinerary-option__sequence-label'))
        .map((label) => label.textContent?.trim()),
    ).toEqual(['L3']);
    expect(option.querySelectorAll('.itinerary-option__sequence-arrow')).toHaveLength(0);
    expect(option.getAttribute('aria-label')).toContain('linha L3;');
    expect(option.getAttribute('aria-label')).toContain('0 baldeações');
  });

  it('keeps route fields editable above results and clears results as soon as they change', () => {
    plan.mockReturnValue(of(JOURNEY_STORY_PLAN));
    const component = fixture.componentInstance;
    component.originControl.setValue(JOURNEY_STORY_ORIGIN, { emitEvent: false });
    component.setOriginSelection(JOURNEY_STORY_ORIGIN);
    component.destinationControl.setValue(JOURNEY_STORY_DESTINATION, {
      emitEvent: false,
    });
    component.setDestinationSelection(JOURNEY_STORY_DESTINATION);

    component.submitRoutes();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.journey-form')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.journey-trip-summary')).toBeNull();
    expect(fixture.nativeElement.querySelector('[aria-label="Alterar viagem"]')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('2 rotas');
    expect(fixture.nativeElement.querySelectorAll('.itinerary-option')).toHaveLength(2);
    expect(
      fixture.nativeElement.querySelector('.journey-results__toolbar'),
    ).not.toBeNull();
    expect(setSnap).toHaveBeenCalledWith('expanded');

    component.originControl.setValue('Avenida Paulista, 1000');
    fixture.detectChanges();
    expect(component.plan()).toBeNull();
    expect(fixture.nativeElement.querySelector('.journey-form')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('.journey-results')).toBeNull();
  });

  it('keeps successful results expanded on desktop', () => {
    const matchMedia = jest
      .spyOn(window, 'matchMedia')
      .mockReturnValue({ matches: true } as MediaQueryList);
    plan.mockReturnValue(of(JOURNEY_STORY_PLAN));
    const component = fixture.componentInstance;
    component.originControl.setValue(JOURNEY_STORY_ORIGIN, { emitEvent: false });
    component.setOriginSelection(JOURNEY_STORY_ORIGIN);
    component.destinationControl.setValue(JOURNEY_STORY_DESTINATION, {
      emitEvent: false,
    });
    component.setDestinationSelection(JOURNEY_STORY_DESTINATION);

    component.submitRoutes();

    expect(setSnap).toHaveBeenLastCalledWith('expanded');
    expect(track.mock.calls).toEqual([
      ['map-journey-search-started', {
        bus: true,
        rail: true,
        scheduled: false,
        preference: 'EARLIEST_ARRIVAL',
      }],
      ['map-journey-search-finished', {
        outcome: 'OK',
        itineraryCount: JOURNEY_STORY_PLAN.itineraries.length,
      }],
    ]);
    matchMedia.mockRestore();
  });

  it('returns to the editable address fields when results expand the panel', async () => {
    plan.mockReturnValue(of(JOURNEY_STORY_PLAN));
    const panelBody = document.createElement('div');
    panelBody.className = 'map-panel__body';
    document.body.appendChild(panelBody);
    panelBody.appendChild(fixture.nativeElement);

    const component = fixture.componentInstance;
    component.originControl.setValue(JOURNEY_STORY_ORIGIN, { emitEvent: false });
    component.setOriginSelection(JOURNEY_STORY_ORIGIN);
    component.destinationControl.setValue(JOURNEY_STORY_DESTINATION, {
      emitEvent: false,
    });
    component.setDestinationSelection(JOURNEY_STORY_DESTINATION);

    panelBody.scrollTop = 180;
    component.submitRoutes();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(panelBody.scrollTop).toBe(0);

    panelBody.remove();
  });

  it('resolves typed origin and destination text on submit without a suggestion click', () => {
    plan.mockReturnValue(of(JOURNEY_STORY_PLAN));
    const component = fixture.componentInstance;
    component.originControl.setValue('Praça da Sé');
    component.destinationControl.setValue('Estação Pinheiros');
    fixture.detectChanges();

    component.submitRoutes();

    expect(searchAddress).toHaveBeenCalledTimes(2);
    expect(plan).toHaveBeenCalledWith(
      expect.objectContaining({
        origin: JOURNEY_STORY_ORIGIN,
        destination: JOURNEY_STORY_DESTINATION,
        modes: ['BUS', 'RAIL'],
        preference: 'EARLIEST_ARRIVAL',
      }),
    );
  });

  it('refreshes resolved text after reopening without searching for addresses again', () => {
    plan.mockReturnValue(of(JOURNEY_STORY_PLAN));
    const component = fixture.componentInstance;
    component.originControl.setValue('Praça da Sé');
    component.destinationControl.setValue('Estação Pinheiros');
    component.submitRoutes();
    fixture.detectChanges();
    expect(plan).toHaveBeenCalledTimes(1);
    fixture.destroy();

    searchAddress.mockClear().mockReturnValue(of([]));
    fixture = TestBed.createComponent(JourneyPlannerComponent);
    fixture.detectChanges();
    fixture.nativeElement.querySelector('[aria-label="Atualizar rotas"]').click();
    expect(searchAddress).not.toHaveBeenCalled();
    expect(plan).toHaveBeenCalledTimes(2);
    expect(plan).toHaveBeenLastCalledWith(expect.objectContaining({
      origin: JOURNEY_STORY_ORIGIN,
      destination: JOURNEY_STORY_DESTINATION,
    }));
  });

  it('prompts for ambiguous Photon matches and continues the pending search after selection', async () => {
    document.body.appendChild(fixture.nativeElement);
    plan.mockReturnValue(of(JOURNEY_STORY_PLAN));
    const component = fixture.componentInstance;
    component.originControl.setValue('Centro');
    component.destinationControl.setValue('Sé');
    fixture.detectChanges();

    component.submitRoutes();
    fixture.detectChanges();
    await fixture.whenStable();

    expect(plan).not.toHaveBeenCalled();
    expect(
      fixture.nativeElement.querySelectorAll('.address-resolution__option'),
    ).toHaveLength(4);

    const originChoice = fixture.nativeElement.querySelector(
      '.journey-addresses__origin .address-resolution__option',
    ) as HTMLButtonElement;
    expect(fixture.nativeElement.querySelector('[role="status"]')?.textContent)
      .toContain('Escolha os endereços de origem e destino');
    expect(document.activeElement).toBe(originChoice);
    originChoice.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(plan).not.toHaveBeenCalled();

    const destinationChoice = fixture.nativeElement.querySelector(
      '.journey-addresses__destination .address-resolution__option',
    ) as HTMLButtonElement;
    expect(document.activeElement).toBe(destinationChoice);
    destinationChoice.click();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(plan).toHaveBeenCalledTimes(1);
    expect(component.plan()).toEqual(JOURNEY_STORY_PLAN);
    expect(component.addressResolutionAnnouncement()).toBe('');
  });

  it('opens only the chosen directions and returns to the same route and bus service', async () => {
    document.body.appendChild(fixture.nativeElement);
    const planner = fixture.componentInstance;
    plan.mockReturnValue(of(JOURNEY_STORY_PLAN));
    planner.originControl.setValue(JOURNEY_STORY_ORIGIN);
    planner.destinationControl.setValue(JOURNEY_STORY_DESTINATION);
    planner.submitRoutes();
    fixture.detectChanges();

    const host: HTMLElement = fixture.nativeElement;
    const options = host.querySelectorAll<HTMLButtonElement>('.itinerary-option');
    expect(host.querySelector('app-journey-itinerary')).toBeNull();
    options[1].click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(host.querySelector('#journey-instructions'));
    expect(options[1].closest('[hidden]')).not.toBeNull();
    expect(planner.selectedItinerary()?.id).toBe(JOURNEY_STORY_PLAN.itineraries[1].id);
    host.querySelector<HTMLButtonElement>('.back-routes')?.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(options[1]);
    expect(options[1].closest('[hidden]')).toBeNull();

    options[0].click();
    fixture.detectChanges();
    host.querySelectorAll<HTMLButtonElement>('.journey-bus-alternatives button')[1].click();
    fixture.detectChanges();
    host.querySelector<HTMLButtonElement>('.back-routes')?.click();
    fixture.detectChanges();
    expect(options[0].textContent).toContain('776M-10');
    options[0].click();
    fixture.detectChanges();
    expect(host.querySelector('.journey-bus-alternatives [aria-pressed="true"]')?.textContent)
      .toContain('776M-10');
    expect(plan).toHaveBeenCalledTimes(1);
  });

  it('switches a bus alternative inside the selected leg and keeps its shared path', () => {
    const servedPlan = JSON.parse(JSON.stringify(JOURNEY_STORY_PLAN)) as RoutingPlan;
    const bus = servedPlan.itineraries[0].legs.find((leg) => leg.mode === 'BUS');
    if (!bus) throw new Error('Story bus leg is missing');
    bus.tripTo = { ...bus.to, label: 'Terminal após o desembarque' };
    plan.mockReturnValue(of(servedPlan));
    const component = fixture.componentInstance;
    component.originControl.setValue(JOURNEY_STORY_ORIGIN, { emitEvent: false });
    component.setOriginSelection(JOURNEY_STORY_ORIGIN);
    component.destinationControl.setValue(JOURNEY_STORY_DESTINATION, {
      emitEvent: false,
    });
    component.setDestinationSelection(JOURNEY_STORY_DESTINATION);
    component.submitRoutes();
    component.requestedDepartureTime.set(JOURNEY_STORY_PLAN.generatedAt);
    fixture.detectChanges();

    const originalLeg = servedPlan.itineraries[0].legs.find(
      (leg) => leg.mode === 'BUS',
    );
    if (!originalLeg?.busAlternatives?.[0]) {
      throw new Error('Story bus alternative is missing');
    }
    fixture.nativeElement.querySelector('.itinerary-option').click();
    fixture.detectChanges();
    const choices = fixture.nativeElement.querySelectorAll(
      '.journey-bus-alternatives__options button',
    ) as NodeListOf<HTMLButtonElement>;
    expect(choices).toHaveLength(2);
    expect(choices[0].getAttribute('aria-pressed')).toBe('true');
    choices[1].click();
    fixture.detectChanges();

    const selectedLeg = component.selectedItinerary()?.legs.find(
      (leg) => leg.id === originalLeg.id,
    );
    expect(selectedLeg?.routeShortName).toBe('776M-10');
    expect(selectedLeg?.startTime).toBe(originalLeg.busAlternatives[0].startTime);
    expect(selectedLeg?.geometry).toEqual(originalLeg.geometry);
    expect(selectedLeg?.tripTo).toBeUndefined();
    expect(showItinerary).toHaveBeenLastCalledWith(component.selectedItinerary());
    expect(choices[0].textContent).toContain('875A-10');
    expect(choices[0].getAttribute('aria-label')).toBe(
      'Ônibus 875A-10, 14:04 a 14:32',
    );
    expect(choices[0].getAttribute('aria-pressed')).toBe('false');
    expect(choices[1].textContent).toContain('776M-10');
    expect(choices[1].getAttribute('aria-label')).toBe(
      'Ônibus 776M-10, 14:03 a 14:31',
    );
    expect(choices[1].getAttribute('aria-pressed')).toBe('true');

    choices[0].click();
    fixture.detectChanges();

    expect(component.selectedItinerary()?.legs.find(
      (leg) => leg.id === originalLeg.id,
    )).toEqual(originalLeg);
    expect(choices[0].getAttribute('aria-pressed')).toBe('true');
    expect(choices[1].getAttribute('aria-pressed')).toBe('false');
    expect(showItinerary).toHaveBeenLastCalledWith(component.selectedItinerary());
  });

  it('updates the selected route summary for a bus alternative without changing ranking or the primary option', () => {
    const sourceItinerary = JSON.parse(
      JSON.stringify(JOURNEY_STORY_PLAN.itineraries[0]),
    ) as RoutingPlan['itineraries'][number];
    const sourceBus = sourceItinerary.legs.find((leg) => leg.mode === 'BUS');
    if (!sourceBus?.busAlternatives?.[0]) {
      throw new Error('Story bus alternative is missing');
    }

    const alternative = {
      ...sourceBus.busAlternatives[0],
      startTime: '2026-10-16T14:13:00-03:00',
      endTime: '2026-10-16T14:47:00-03:00',
      scheduledStartTime: '2026-10-16T14:13:00-03:00',
      scheduledEndTime: '2026-10-16T14:47:00-03:00',
      duration: 2_040,
      estimatedTimetable: true,
    };
    const primaryBus = {
      ...sourceBus,
      busAlternatives: [alternative],
    };
    const primaryItinerary = {
      ...sourceItinerary,
      id: 'story:direct-primary',
      startTime: primaryBus.startTime,
      endTime: primaryBus.endTime,
      duration: primaryBus.duration,
      transfers: 0,
      walkingDuration: 0,
      walkingDistance: 0,
      legs: [primaryBus],
    };
    const backupBus = {
      ...primaryBus,
      id: 'story:backup-bus',
      routeId: 'story:875c-10',
      routeShortName: '875C-10',
      tripId: 'story:backup-trip',
      endTime: '2026-10-16T14:40:00-03:00',
      scheduledEndTime: '2026-10-16T14:40:00-03:00',
      duration: 2_160,
      busAlternatives: [],
    };
    const backupItinerary = {
      ...primaryItinerary,
      id: 'story:direct-backup',
      endTime: backupBus.endTime,
      duration: backupBus.duration,
      legs: [backupBus],
    };
    plan.mockReturnValue(of({
      ...JOURNEY_STORY_PLAN,
      itineraries: [primaryItinerary, backupItinerary],
    }));

    const component = fixture.componentInstance;
    component.originControl.setValue(JOURNEY_STORY_ORIGIN, { emitEvent: false });
    component.setOriginSelection(JOURNEY_STORY_ORIGIN);
    component.destinationControl.setValue(JOURNEY_STORY_DESTINATION, {
      emitEvent: false,
    });
    component.setDestinationSelection(JOURNEY_STORY_DESTINATION);
    component.submitRoutes();
    component.requestedDepartureTime.set(JOURNEY_STORY_PLAN.generatedAt);
    fixture.detectChanges();

    const rankedIds = component.orderedItineraries().map((itinerary) => itinerary.id);
    const selectedPrimary = component.selectedOriginalItinerary();
    expect(rankedIds).toEqual(['story:direct-primary', 'story:direct-backup']);
    expect(selectedPrimary).toBe(primaryItinerary);

    fixture.nativeElement.querySelector('.itinerary-option').click();
    fixture.detectChanges();
    const alternativeButtons = fixture.nativeElement.querySelectorAll(
      '.journey-bus-alternatives__options button',
    ) as NodeListOf<HTMLButtonElement>;
    expect(alternativeButtons).toHaveLength(2);
    alternativeButtons[1].click();
    fixture.detectChanges();

    const selected = component.selectedItinerary();
    const routeOptions = Array.from(
      fixture.nativeElement.querySelectorAll('.itinerary-option'),
    ) as HTMLButtonElement[];
    expect(selected?.startTime).toBe(alternative.startTime);
    expect(selected?.endTime).toBe(alternative.endTime);
    expect(selected?.duration).toBe(alternative.duration);
    expect(routeOptions[0].textContent).toContain('776M-10');
    expect(routeOptions[0].textContent).toContain('14:13 - 14:47');
    expect(routeOptions[0].textContent).toContain('34 min');
    expect(routeOptions[0].textContent).toContain('Horário estimado');
    expect(routeOptions[0].getAttribute('aria-label')).toContain(
      'linha 776M-10; 14:13 a 14:47, 34 min',
    );
    expect(component.orderedItineraries().map((itinerary) => itinerary.id))
      .toEqual(rankedIds);
    expect(component.selectedOriginalItinerary()).toBe(selectedPrimary);
    expect(selectedPrimary?.endTime).toBe(primaryBus.endTime);

    alternativeButtons[0].click();
    fixture.detectChanges();

    expect(component.selectedItinerary()).toBe(selectedPrimary);
    expect(routeOptions[0].textContent).toContain('875A-10');
    expect(routeOptions[0].textContent).toContain('14:04 - 14:32');
    expect(routeOptions[0].textContent).toContain('28 min');
    expect(routeOptions[0].textContent).not.toContain('Horário estimado');
  });

  it('keeps access and egress times fixed when an internal bus alternative changes', () => {
    const servedPlan = JSON.parse(JSON.stringify(JOURNEY_STORY_PLAN)) as RoutingPlan;
    const itinerary = servedPlan.itineraries[0];
    const bus = itinerary.legs.find((leg) => leg.mode === 'BUS');
    if (!bus?.busAlternatives?.[0]) {
      throw new Error('Story bus alternative is missing');
    }
    const alternative = bus.busAlternatives[0];
    alternative.startTime = '2026-10-16T14:13:00-03:00';
    alternative.endTime = '2026-10-16T14:41:00-03:00';
    alternative.scheduledStartTime = alternative.startTime;
    alternative.scheduledEndTime = alternative.endTime;
    alternative.estimatedTimetable = true;
    plan.mockReturnValue(of(servedPlan));

    const component = fixture.componentInstance;
    component.originControl.setValue(JOURNEY_STORY_ORIGIN, { emitEvent: false });
    component.setOriginSelection(JOURNEY_STORY_ORIGIN);
    component.destinationControl.setValue(JOURNEY_STORY_DESTINATION, {
      emitEvent: false,
    });
    component.setDestinationSelection(JOURNEY_STORY_DESTINATION);
    component.submitRoutes();
    component.requestedDepartureTime.set(JOURNEY_STORY_PLAN.generatedAt);
    fixture.detectChanges();

    const firstLeg = itinerary.legs[0];
    const lastLeg = itinerary.legs[itinerary.legs.length - 1];
    if (!firstLeg || !lastLeg) throw new Error('Story itinerary needs outer walk legs');
    fixture.nativeElement.querySelector('.itinerary-option').click();
    fixture.detectChanges();
    const alternativeButton = fixture.nativeElement.querySelectorAll(
      '.journey-bus-alternatives__options button',
    )[1] as HTMLButtonElement;
    alternativeButton.click();
    fixture.detectChanges();

    const selected = component.selectedItinerary();
    const routeOption = fixture.nativeElement.querySelector(
      '.itinerary-option',
    ) as HTMLButtonElement;
    expect(selected?.startTime).toBe(firstLeg.startTime);
    expect(selected?.endTime).toBe(lastLeg.endTime);
    expect(selected?.duration).toBe(
      (Date.parse(lastLeg.endTime) - Date.parse(firstLeg.startTime)) / 1000,
    );
    expect(routeOption.textContent).toContain('776M-10');
    expect(routeOption.textContent).toContain('14:00 - 15:04');
    expect(routeOption.textContent).toContain('Horário estimado');
    expect(routeOption.getAttribute('aria-label')).toContain(
      'linha 776M-10',
    );
    expect(routeOption.getAttribute('aria-label')).toContain('14:00 a 15:04');
  });

  it('clears the location loading state when the user edits the origin mid-request', async () => {
    let resolveLocation!: (value: null) => void;
    requestLocation.mockReturnValueOnce(
      new Promise<null>((resolve) => { resolveLocation = resolve; }),
    );
    const component = fixture.componentInstance;
    const pending = component.useCurrentLocation();
    expect(component.isRequestingLocation()).toBe(true);

    component.originControl.setValue('Praça da Sé');
    fixture.detectChanges();
    expect(component.isRequestingLocation()).toBe(false);

    resolveLocation(null);
    await pending;
    expect(component.isRequestingLocation()).toBe(false);
  });
});
