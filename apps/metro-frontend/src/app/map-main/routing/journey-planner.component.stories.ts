import {
  ChangeDetectionStrategy,
  Component,
  afterNextRender,
  inject,
  input,
  viewChild,
} from '@angular/core';
import { applicationConfig, Meta, moduleMetadata, StoryObj } from '@storybook/angular';
import { NEVER, Observable, Subject, of, take, throwError } from 'rxjs';
import { CityContextService } from '../../cities/city-context.service';
import { AddressSearchService } from '../components/address-search-dialog/address-search.service';
import { GeolocationService } from '@metro/shared/geolocation';
import type { RoutingPlan, RoutingRequest } from '@metro/shared/routing-contracts';
import { JourneyRouteLayerService } from './journey-route-layer.service';
import { JourneyPlannerComponent } from './journey-planner.component';
import { JourneyPlanningService } from './journey-planning.service';
import { JourneyPlannerSessionService } from './journey-planner-session.service';
import { formatSaoPauloDateTimeInput } from './routing.utils';
import {
  JOURNEY_STORY_ADDRESSES,
  JOURNEY_STORY_DESTINATION,
  JOURNEY_STORY_LINE_DESTINATION,
  JOURNEY_STORY_LINE_ORIGIN,
  JOURNEY_STORY_LINE_SEQUENCE_PLAN,
  JOURNEY_STORY_NO_ROUTES,
  JOURNEY_STORY_ORIGIN,
  JOURNEY_STORY_PLAN,
  JOURNEY_STORY_UNAVAILABLE,
} from './routing.fixtures';

type StoryState =
  | 'empty'
  | 'location'
  | 'denied'
  | 'locating'
  | 'resolving'
  | 'service-updates'
  | 'walking'
  | 'long-labels'
  | 'form'
  | 'search'
  | 'ambiguous'
  | 'stale'
  | 'results'
  | 'dark-results'
  | 'live-results'
  | 'line-results'
  | 'no-routes'
  | 'unavailable'
  | 'overnight'
  | 'partial'
  | 'error'
  | 'loading';
type JourneyPlannerStoryArgs = { state: StoryState };

class StoryGeolocation {
  state: StoryState = 'empty';
  location = () => null;
  permission = () => this.state === 'denied' ? 'denied' : 'prompt';

  async requestLocation() {
    if (this.state === 'locating') return new Promise<never>(() => undefined);
    return this.state === 'location' ? JOURNEY_STORY_ORIGIN : null;
  }
}

class StoryJourneyPlanningService {
  private response = new Subject<RoutingPlan>();
  private lastPlan: RoutingPlan | undefined;

  plan(request: RoutingRequest): Observable<RoutingPlan> {
    if (this.lastPlan) return of(freshStoryPlan(this.lastPlan, request.departureTime));
    return this.response.asObservable().pipe(take(1));
  }

  reset(): void {
    this.response = new Subject<RoutingPlan>();
    this.lastPlan = undefined;
  }

  resolve(plan: RoutingPlan, fresh = true): void {
    this.lastPlan = plan;
    this.response.next(fresh ? freshStoryPlan(plan) : plan);
    this.response.complete();
  }

  fail(): void {
    this.response.error(new Error('Synthetic connection failure'));
  }
}

function freshStoryPlan(plan: RoutingPlan, departureTime?: string): RoutingPlan {
  const now = Date.now();
  const departure = departureTime ? Date.parse(departureTime) : now + 5 * 60_000;
  const offset = departure - Date.parse(plan.itineraries[0]?.startTime ?? plan.generatedAt);
  const journeyTimes = new Set(['startTime', 'endTime', 'scheduledStartTime', 'scheduledEndTime', 'nextArrivalTime']);
  return JSON.parse(JSON.stringify(plan), (key, value: unknown) => {
    if (key === 'generatedAt' || key === 'checkedAt') return new Date(now).toISOString();
    return journeyTimes.has(key) && typeof value === 'string'
      ? new Date(Date.parse(value) + offset).toISOString() : value;
  }) as RoutingPlan;
}

@Component({
  selector: 'app-journey-planner-story-host',
  imports: [JourneyPlannerComponent],
  template: '<app-journey-planner />',
  host: {
    '[style.width]': "state() === 'line-results' ? '320px' : null",
    '[class.dark-results]': "state() === 'dark-results'",
  },
  styles: `
    :host {
      display: block;
      width: min(440px, 100%);
      max-height: min(900px, 100vh);
      overflow: auto;
      color: var(--mat-sys-on-surface);
      background: var(--mat-sys-surface-container-low);
    }
    :host(.dark-results) {
      color-scheme: dark;
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class JourneyPlannerStoryHostComponent {
  readonly state = input<StoryState>('form');
  private readonly geolocation = inject(GeolocationService) as unknown as StoryGeolocation;
  private readonly planner = viewChild(JourneyPlannerComponent);
  private readonly planning = inject(
    JourneyPlanningService,
  ) as unknown as StoryJourneyPlanningService;

  constructor() {
    afterNextRender(() => this.prepareStory());
  }

  private prepareStory(): void {
    const planner = this.planner();
    if (!planner) return;

    this.planning.reset();
    planner.clearJourney();
    const state = this.state();
    this.geolocation.state = state;
    if (state === 'empty') return;
    if (state === 'location' || state === 'denied' || state === 'locating') {
      void planner.useCurrentLocation();
      return;
    }
    if (state === 'resolving') {
      planner.originControl.setValue('Localizando');
      planner.destinationControl.setValue(JOURNEY_STORY_DESTINATION);
      planner.submitRoutes();
      return;
    }
    if (this.state() === 'search') {
      planner.originControl.setValue('Praça da');
      return;
    }

    if (this.state() === 'ambiguous') {
      planner.originControl.setValue('Centro');
      planner.destinationControl.setValue('Sé');
      planner.submitRoutes();
      return;
    }

    const walk = { ...JOURNEY_STORY_PLAN.itineraries[0].legs[0], walkKind: 'DIRECT' as const };
    const isLineSequenceStory = this.state() === 'line-results';
    const origin = isLineSequenceStory ? JOURNEY_STORY_LINE_ORIGIN : JOURNEY_STORY_ORIGIN;
    const destination = this.state() === 'walking' ? walk.to : isLineSequenceStory
      ? JOURNEY_STORY_LINE_DESTINATION
      : JOURNEY_STORY_DESTINATION;
    planner.originControl.setValue(origin, { emitEvent: false });
    planner.setOriginSelection(origin);
    planner.destinationControl.setValue(destination, {
      emitEvent: false,
    });
    planner.setDestinationSelection(destination);

    if (state === 'form') return;
    if (state === 'long-labels') {
      const terminal = { ...destination, label: 'Terminal de Integração Metropolitana de Pinheiros, acesso pela Avenida das Nações Unidas' };
      planner.destinationControl.setValue(terminal, { emitEvent: false });
      planner.setDestinationSelection(terminal);
    }
    planner.submitRoutes();
    if (state === 'walking') {
      this.planning.resolve({
        ...JOURNEY_STORY_PLAN,
        warnings: [],
        itineraries: [{
          id: 'walk', legs: [walk], transfers: 0,
          duration: walk.duration, walkingDuration: walk.duration,
          walkingDistance: walk.distance ?? 0,
          startTime: walk.startTime, endTime: walk.endTime,
        }],
      });
    }
    if (state === 'long-labels') {
      const plan = structuredClone(JOURNEY_STORY_PLAN);
      const bus = plan.itineraries[0].legs.find((leg) => leg.mode === 'BUS');
      if (bus) bus.routeShortName = 'Expresso metropolitano 875A-10';
      this.planning.resolve(plan);
    }
    if (state === 'service-updates') {
      const plan = structuredClone(JOURNEY_STORY_PLAN);
      plan.warnings.push('Não foi possível buscar todas as alternativas de transporte.');
      const rail = plan.itineraries[0].legs.find((leg) => leg.mode === 'RAIL');
      if (rail) {
        rail.liveInfo = { checkedAt: plan.generatedAt, status: 'OperacaoEncerrada', notice: 'Operação encerrada nesta linha.' };
        if (rail.railGuidance) rail.railGuidance.disembarkingSide = 'both';
      }
      const bus = plan.itineraries[1].legs.find((leg) => leg.mode === 'BUS');
      if (bus) {
        delete bus.routeShortName;
        bus.realTime = true;
        bus.liveInfo = { checkedAt: plan.generatedAt, status: 'OperacaoParcial', notice: 'Consulte o serviço antes de embarcar.' };
      }
      this.planning.resolve(plan);
    }
    if (state === 'stale') this.planning.resolve(JOURNEY_STORY_PLAN, false);
    if (state === 'results' || state === 'dark-results') this.planning.resolve(JOURNEY_STORY_PLAN);
    if (state === 'live-results') {
      const live = structuredClone(JOURNEY_STORY_PLAN);
      const rail = live.itineraries[0].legs.find((leg) => leg.mode === 'RAIL');
      if (rail) rail.liveInfo = {
        checkedAt: live.generatedAt,
        status: 'Paralisada',
        notice: 'Cenário ilustrativo: paralisação informada nesta linha. Confirme a operação antes do embarque.',
      };
      const bus = live.itineraries[1].legs.find((leg) => leg.mode === 'BUS');
      if (bus) bus.liveInfo = {
        checkedAt: live.generatedAt,
        nextArrivalTime: bus.startTime,
        notice: 'Previsão ilustrativa para este ponto e sentido; não identifica a viagem programada nem altera os horários da rota.',
      };
      this.planning.resolve(live);
    }
    if (state === 'line-results') this.planning.resolve(JOURNEY_STORY_LINE_SEQUENCE_PLAN);
    if (state === 'no-routes') this.planning.resolve(JOURNEY_STORY_NO_ROUTES);
    if (state === 'unavailable') this.planning.resolve(JOURNEY_STORY_UNAVAILABLE);
    if (state === 'error') this.planning.fail();
    if (state === 'partial') {
      this.planning.resolve({
        ...JOURNEY_STORY_NO_ROUTES,
        warnings: ['Não foi possível buscar todas as alternativas de transporte.'],
      });
    }
    if (state === 'overnight') {
      const day = formatSaoPauloDateTimeInput(new Date(Date.now() + 86_400_000)).slice(0, 10);
      const departure = `${day}T23:39:00-03:00`;
      const offset = Date.parse(departure) - Date.parse(JOURNEY_STORY_PLAN.itineraries[0].startTime);
      const timeFields = new Set(['startTime', 'endTime', 'scheduledStartTime', 'scheduledEndTime']);
      const overnight = JSON.parse(JSON.stringify(JOURNEY_STORY_PLAN), (key, value: unknown) =>
        timeFields.has(key) && typeof value === 'string'
          ? new Date(Date.parse(value) + offset).toISOString() : value,
      ) as RoutingPlan;
      planner.requestedDepartureTime.set(departure);
      planner.departureMode.set('SCHEDULED');
      planner.departureControl.setValue(`${day}T23:39`, { emitEvent: false });
      this.planning.resolve(overnight, false);
    }
  }
}

const meta: Meta<JourneyPlannerStoryArgs> = {
  title: 'Bus/Map/JourneyPlanner',
  component: JourneyPlannerComponent,
  tags: ['autodocs'],
  decorators: [
    moduleMetadata({ imports: [JourneyPlannerStoryHostComponent] }),
    applicationConfig({
      providers: [
        JourneyPlannerSessionService,
        {
          provide: CityContextService,
          useValue: {
            city: () => ({
              map: { center: { latitude: -23.55, longitude: -46.63 } },
              searchPriorityCities: [],
            }),
          },
        },
        {
          provide: AddressSearchService,
          useValue: {
            search: (query: string) => {
              if (query === 'Sem resultado') return of([]);
              if (query === 'Localizando') return NEVER;
              if (query === 'Falha') return throwError(() => new Error('Search failed'));
              return of(JOURNEY_STORY_ADDRESSES);
            },
          },
        },
        { provide: GeolocationService, useClass: StoryGeolocation },
        {
          provide: JourneyRouteLayerService,
          useValue: { clear: () => undefined, showItinerary: () => undefined },
        },
        {
          provide: JourneyPlanningService,
          useClass: StoryJourneyPlanningService,
        },
      ],
    }),
  ],
  parameters: {
    layout: 'padded',
    docs: {
      description: {
        component:
          'Address suggestions, submit-time resolution and itinerary values use synthetic fixtures. Ambiguous places remain choices until the rider confirms the intended location; none of these values represent a published trip.',
      },
    },
  },
  args: { state: 'form' },
  render: (args) => ({
    props: { state: args.state },
    template: '<app-journey-planner-story-host [state]="state" />',
  }),
};

export default meta;

type Story = StoryObj<JourneyPlannerStoryArgs>;

export const Form: Story = {
  args: { state: 'form' },
};

export const AddressSuggestions: Story = {
  args: { state: 'search' },
};

export const AmbiguousAddress: Story = {
  args: { state: 'ambiguous' },
};

export const Results: Story = {
  args: { state: 'results' },
};

export const ResultsDark: Story = { args: { state: 'dark-results' } };

export const LiveContext: Story = { args: { state: 'live-results' } };

export const LineSequences: Story = {
  args: { state: 'line-results' },
  parameters: {
    docs: {
      description: {
        story:
          'Dados sintéticos destacam uma linha direta, uma viagem com troca de linha e uma alternativa com quatro ônibus. A sequência longa ocupa mais de uma linha em uma largura móvel estreita.',
      },
    },
  },
};

export const NoRoutes: Story = {
  args: { state: 'no-routes' },
};

export const Unavailable: Story = {
  args: { state: 'unavailable' },
};

export const Loading: Story = {
  args: { state: 'loading' },
};

export const Overnight: Story = {
  args: { state: 'overnight' },
};

export const PartialSearch: Story = {
  args: { state: 'partial' },
};

export const ConnectionFailure: Story = {
  args: { state: 'error' },
};

export const StaleNowResults: Story = { args: { state: 'stale' } };

export const Empty: Story = { args: { state: 'empty' } };
export const WalkingOnly: Story = { args: { state: 'walking' } };
export const LongLabels: Story = { args: { state: 'long-labels' } };

export const CurrentLocation: Story = { args: { state: 'location' } };
export const LocationDenied: Story = { args: { state: 'denied' } };
export const Locating: Story = { args: { state: 'locating' } };
export const Resolving: Story = { args: { state: 'resolving' } };
export const ServiceUpdates: Story = { args: { state: 'service-updates' } };
