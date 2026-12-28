import { CityContextService } from '@metro/shared/cities/angular';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  signal,
  viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ReactiveFormsModule } from '@angular/forms';
import { MatIconModule } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { GeolocationService } from '@metro/shared/geolocation';
import type {
  RoutingItinerary,
  RoutingLocation,
  RoutingLeg,
  RoutingPreference,
  RoutingTransitMode,
} from '@metro/shared/routing-contracts';
import { journeyBadgeColor, journeyTextColor } from './journey-colors';
import { Subscription, finalize, forkJoin } from 'rxjs';
import { JourneyAddressFieldComponent } from './journey-address-field.component';
import type { JourneyAddressControlValue } from './journey-address-field.component';
import { JourneyItineraryComponent } from './journey-itinerary.component';
import { JourneySearchService } from './journey-search.service';
import { JourneyPlannerSessionService } from './journey-planner-session.service';
import { JourneyRouteLayerService } from './journey-route-layer.service';
import { MapPanelService } from '../components/map/map-panel/map-panel.service';
import { AnalyticsService } from '../../shared/services/analytics.service';
import {
  formatRoutingDuration,
  formatRoutingDistance,
  formatJourneyDateTime,
  formatJourneyDateTimeInput,
  formatJourneyTime,
  ROUTING_PREFERENCES,
  journeyDateTimeToIso,
} from './routing.utils';

type ItinerarySequenceSegment =
  | { kind: 'line'; label: string; leg: RoutingLeg }
  | { kind: 'mode'; label: 'Ônibus' | 'Trem e metrô'; leg: RoutingLeg }
  | { kind: 'walk'; label: 'A pé' | 'caminhada' };

@Component({
  selector: 'app-journey-planner',
  providers: [JourneySearchService],
  imports: [
    JourneyAddressFieldComponent,
    JourneyItineraryComponent,
    MatIconModule,
    MatMenuModule,
    MatProgressSpinnerModule,
    ReactiveFormsModule,
  ],
  templateUrl: './journey-planner.component.html',
  styleUrl: './journey-planner.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class JourneyPlannerComponent {
  readonly cityContext = inject(CityContextService);
  private readonly session = inject(JourneyPlannerSessionService);
  private readonly analytics = inject(AnalyticsService);
  readonly originControl = this.session.originControl;
  readonly destinationControl = this.session.destinationControl;
  readonly departureControl = this.session.departureControl;
  readonly origin = this.session.origin;
  readonly destination = this.session.destination;
  readonly modes = this.session.modes;
  readonly preference = this.session.preference;
  readonly departureMode = this.session.departureMode;
  readonly requestedDepartureTime = this.session.requestedDepartureTime;
  readonly preferences = ROUTING_PREFERENCES;
  readonly lineColor = journeyBadgeColor;
  readonly lineTextColor = journeyTextColor;
  readonly viewingInstructions = signal(false);
  readonly isEditing = signal(false);
  readonly isPlanStale = this.session.isPlanStale;
  readonly showTripSummary = computed(() =>
    this.plan()?.status === 'OK' && this.orderedItineraries().length > 0 && !this.isEditing(),
  );
  readonly resultAnnouncement = computed(() => {
    if (this.isPlanStale()) return 'Os horários desta busca passaram. Atualize as rotas para sair agora.';
    if (this.isSearching()) return 'Buscando rotas.';
    const result = this.plan();
    if (!result) return '';
    if (result.status === 'UNAVAILABLE') return 'O planejador está indisponível.';
    return this.itineraryCountLabel(this.orderedItineraries().length);
  });
  readonly hasNextDayTimes = computed(() => this.itineraryOptions().some((itinerary) =>
    this.formatTime(itinerary.endTime).includes('(+'),
  ));
  private readonly search = inject(JourneySearchService);
  readonly isSearching = this.search.isSearching;
  readonly isSlowSearch = this.search.isSlowSearch;
  readonly isResolvingAddresses = signal(false);
  readonly isSubmitting = computed(
    () => this.isResolvingAddresses() || this.isSearching(),
  );
  readonly isRequestingLocation = signal(false);
  readonly locationError = signal('');
  readonly showValidation = signal(false);
  readonly hasSearched = this.session.hasSearched;
  readonly plan = this.session.plan;
  readonly hasSearchError = this.session.hasSearchError;
  readonly addressResolutionAnnouncement = signal('');
  readonly selectedItineraryId = this.session.selectedItineraryId;
  readonly selectedBusAlternativeIds = this.session.selectedBusAlternativeIds;
  readonly hasNoModes = computed(() => this.modes().length === 0);
  readonly orderedItineraries = this.session.orderedItineraries;
  readonly selectedOriginalItinerary = this.session.selectedOriginalItinerary;
  readonly selectedItinerary = this.session.selectedItinerary;
  readonly itineraryOptions = computed(() => {
    const itineraries = this.orderedItineraries();
    const selected = this.selectedItinerary();
    if (!selected) return itineraries;
    return itineraries.map((itinerary) =>
      itinerary.id === selected.id ? selected : itinerary,
    );
  });

  private readonly geolocation = inject(GeolocationService);
  private readonly routeLayer = inject(JourneyRouteLayerService);
  private readonly mapPanel = inject(MapPanelService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly hostElement = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly injector = inject(Injector);
  private readonly originField = viewChild<JourneyAddressFieldComponent>('originField');
  private readonly destinationField = viewChild<JourneyAddressFieldComponent>(
    'destinationField',
  );
  private requestRevision = 0;
  private locationRequestRevision = 0;
  private activeResolution: Subscription | null = null;
  private continueSubmitAfterAddressChoice = false;

  constructor() {
    this.departureControl.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.invalidatePlan());
    this.destroyRef.onDestroy(() => {
      this.locationRequestRevision++;
      this.cancelRequest();
    });
  }

  expandForInput(event: FocusEvent): void {
    if (event.target instanceof HTMLInputElement) this.mapPanel.setSnap('expanded');
  }

  setOriginSelection(location: RoutingLocation | null): void {
    const shouldContinue = location !== null && this.continueSubmitAfterAddressChoice;
    if (!location) this.continueSubmitAfterAddressChoice = false;
    this.locationRequestRevision++;
    this.isRequestingLocation.set(false);
    this.locationError.set('');
    this.origin.set(location);
    this.invalidatePlan(shouldContinue);
    if (shouldContinue) queueMicrotask(() => this.submitRoutes());
  }

  setDestinationSelection(location: RoutingLocation | null): void {
    const shouldContinue = location !== null && this.continueSubmitAfterAddressChoice;
    if (!location) this.continueSubmitAfterAddressChoice = false;
    this.destination.set(location);
    this.invalidatePlan(shouldContinue);
    if (shouldContinue) queueMicrotask(() => this.submitRoutes());
  }

  toggleMode(mode: RoutingTransitMode): void {
    const next = new Set(this.modes());
    if (next.has(mode)) next.delete(mode);
    else next.add(mode);
    this.modes.set([...next]);
    this.invalidatePlan();
  }

  setPreference(preference: RoutingPreference): void {
    this.preference.set(preference);
    this.selectedBusAlternativeIds.set({});
    const first = this.orderedItineraries()[0];
    this.selectedItineraryId.set(first?.id ?? null);
    const selected = this.selectedItinerary();
    if (selected && !this.isPlanStale()) this.routeLayer.showItinerary(selected);
    else this.routeLayer.clear();
  }

  swapPlaces(): void {
    const originValue = this.originControl.value;
    const destinationValue = this.destinationControl.value;
    this.originControl.setValue(destinationValue);
    this.destinationControl.setValue(originValue);
  }

  setDepartureMode(mode: 'NOW' | 'SCHEDULED'): void {
    if (this.departureMode() === mode) return;
    this.departureMode.set(mode);
    if (mode === 'SCHEDULED') this.mapPanel.setSnap('expanded');
    if (mode === 'SCHEDULED' && !this.departureControl.value) {
      this.departureControl.setValue(
        formatJourneyDateTimeInput(new Date(Date.now() + 15 * 60_000), this.cityContext.city()),
      );
    }
    this.invalidatePlan();
  }

  setDepartureToNow(): void {
    this.setDepartureMode('NOW');
  }

  formatRequestedDeparture(): string {
    return formatJourneyDateTime(this.requestedDepartureTime() ?? undefined, this.cityContext.city());
  }

  departureLabel(): string {
    if (this.departureMode() === 'NOW') return 'Saída agora';
    const departureTime = journeyDateTimeToIso(this.departureControl.value, this.cityContext.city());
    return `Saída ${formatJourneyDateTime(departureTime ?? undefined, this.cityContext.city())}`;
  }

  departureError(): string {
    if (!this.showValidation() || this.departureMode() === 'NOW') return '';
    const departureTime = journeyDateTimeToIso(this.departureControl.value, this.cityContext.city());
    if (!departureTime) return 'Informe uma data e um horário válidos.';

    const departureAt = Date.parse(departureTime);
    const now = Date.now();
    if (departureAt < now) return 'Escolha um horário a partir de agora.';
    if (departureAt > now + 30 * 86_400_000) {
      return 'Escolha um horário nos próximos 30 dias.';
    }
    return '';
  }

  async useCurrentLocation(): Promise<void> {
    const requestRevision = ++this.locationRequestRevision;
    this.mapPanel.setSnap('expanded');
    this.isRequestingLocation.set(true);
    this.locationError.set('');
    try {
      const location = await this.geolocation.requestLocation();
      if (requestRevision !== this.locationRequestRevision) return;
      if (!location) {
        this.locationError.set(
          this.geolocation.permission() === 'denied'
            ? 'Permita o acesso à localização nas configurações do navegador.'
            : 'Não foi possível obter sua localização. Tente novamente.',
        );
        return;
      }

      const origin: RoutingLocation = {
        latitude: location.latitude,
        longitude: location.longitude,
        label: 'Minha localização',
      };
      this.isRequestingLocation.set(false);
      this.originControl.setValue(origin);
    } catch {
      if (requestRevision === this.locationRequestRevision) {
        this.locationError.set(
          'Não foi possível obter sua localização. Tente novamente.',
        );
      }
    } finally {
      if (requestRevision === this.locationRequestRevision) {
        this.isRequestingLocation.set(false);
      }
    }
  }

  submitRoutes(): void {
    this.viewingInstructions.set(false);
    this.showValidation.set(true);
    this.mapPanel.setSnap('expanded');
    this.continueSubmitAfterAddressChoice = false;

    const departureTime = this.departureMode() === 'SCHEDULED'
      ? journeyDateTimeToIso(this.departureControl.value, this.cityContext.city())
      : undefined;
    if (
      !this.hasAddressText(this.originControl.value) ||
      !this.hasAddressText(this.destinationControl.value) ||
      this.modes().length === 0 ||
      this.departureError()
    ) {
      this.isEditing.set(true);
      return;
    }

    this.hasSearched.set(true);

    const originField = this.originField();
    const destinationField = this.destinationField();
    if (!originField || !destinationField) return;

    this.cancelRequest();
    const revision = this.requestRevision;
    this.hasSearchError.set(false);
    this.isResolvingAddresses.set(true);
    this.activeResolution = forkJoin({
      origin: originField.resolveCurrentValue(),
      destination: destinationField.resolveCurrentValue(),
    })
      .pipe(
        takeUntilDestroyed(this.destroyRef),
        finalize(() => {
          if (revision === this.requestRevision) {
            this.isResolvingAddresses.set(false);
            this.activeResolution = null;
          }
        }),
      )
      .subscribe({
        next: ({ origin, destination }) => {
          if (revision !== this.requestRevision) return;
          const resolutions = [origin, destination];
          this.continueSubmitAfterAddressChoice = resolutions.some(
            (resolution) => resolution.kind === 'ambiguous',
          );
          if (resolutions.some((resolution) => resolution.kind !== 'resolved')) {
            if (this.continueSubmitAfterAddressChoice) {
              this.addressResolutionAnnouncement.set(
                origin.kind === 'ambiguous' && destination.kind === 'ambiguous'
                  ? 'Escolha os endereços de origem e destino para continuar.'
                  : origin.kind === 'ambiguous'
                    ? 'Escolha o endereço de origem para continuar.'
                    : 'Escolha o endereço de destino para continuar.',
              );
              afterNextRender(() => {
                if (revision !== this.requestRevision) return;
                const field = origin.kind === 'ambiguous' ? originField : destinationField;
                field.focusResolutionChoice();
              }, { injector: this.injector });
            }
            return;
          }

          if (origin.kind !== 'resolved' || destination.kind !== 'resolved') return;
          // Keep the resolved coordinates across panel replacements without
          // firing the valueChanges handlers that cancel this submission.
          this.originControl.setValue(origin.location, { emitEvent: false });
          this.destinationControl.setValue(destination.location, { emitEvent: false });
          this.origin.set(origin.location);
          this.destination.set(destination.location);
          this.search.start(
            {
              origin: origin.location,
              destination: destination.location,
              ...(departureTime ? { departureTime } : {}),
              modes: [...this.modes()],
              preference: this.preference(),
            },
            () => {
              if (this.plan()) this.isEditing.set(false);
              afterNextRender(() => this.resetPanelBodyScroll(), { injector: this.injector });
            },
          );
        },
        error: () => {
          if (revision === this.requestRevision) {
            this.isResolvingAddresses.set(false);
            this.hasSearchError.set(true);
          }
        },
      });
  }

  selectItinerary(itinerary: RoutingItinerary): void {
    this.analytics.track('map-journey-itinerary-selected', {
      firstOption: this.orderedItineraries()[0]?.id === itinerary.id,
    });
    if (this.selectedItineraryId() !== itinerary.id) {
      this.selectedBusAlternativeIds.set({});
      this.selectedItineraryId.set(itinerary.id);
    }
    if (!this.isPlanStale()) this.routeLayer.showItinerary(this.selectedItinerary() ?? itinerary);
  }

  selectBusAlternative(selection: {
    legId: string;
    alternativeId: string | null;
  }): void {
    const itinerary = this.selectedItinerary();
    const leg = itinerary?.legs.find((item) => item.id === selection.legId);
    if (!leg) return;
    if (
      selection.alternativeId !== null &&
      !leg.busAlternatives?.some((alternative) => alternative.id === selection.alternativeId)
    ) {
      return;
    }

    this.selectedBusAlternativeIds.update((current) => {
      const next = { ...current };
      if (selection.alternativeId === null) delete next[selection.legId];
      else next[selection.legId] = selection.alternativeId;
      return next;
    });
    const selected = this.selectedItinerary();
    if (selected && !this.isPlanStale()) this.routeLayer.showItinerary(selected);
  }

  hasAddressText(value: JourneyAddressControlValue): boolean {
    return typeof value !== 'string' || value.trim().length > 0;
  }

  requiredOriginError(): string {
    return this.showValidation() && !this.hasAddressText(this.originControl.value)
      ? 'Informe um ponto de partida.'
      : '';
  }

  requiredDestinationError(): string {
    return this.showValidation() && !this.hasAddressText(this.destinationControl.value)
      ? 'Informe um destino.'
      : '';
  }

  modeError(): string {
    return this.showValidation() && this.hasNoModes()
      ? 'Escolha ao menos um meio de transporte.'
      : '';
  }

  preferenceLabel(): string {
    return this.preferences.find(
      (option) => option.value === this.preference(),
    )?.label ?? this.preferences[0].label;
  }

  transferLabel(count: number): string {
    if (count === 0) return 'Sem baldeação';
    return count === 1 ? '1 baldeação' : `${count} baldeações`;
  }

  itineraryLabel(itinerary: RoutingItinerary): string {
    const transfers = itinerary.transfers === 1
      ? '1 baldeação'
      : `${itinerary.transfers} baldeações`;
    const lines = this.itinerarySequence(itinerary)
      .map((segment) => segment.kind === 'line'
        ? `linha ${segment.label}`
        : segment.label.toLocaleLowerCase('pt-BR'))
      .join(', ');
    const confidence = this.itineraryTimeConfidenceLabel(itinerary);
    const confidenceText = confidence ? `; ${confidence.toLocaleLowerCase('pt-BR')}` : '';
    const warning = this.itineraryLiveWarning(itinerary);
    const warningText = warning ? `; ${warning}` : '';
    return `${lines}; ${this.formatTime(itinerary.startTime)} a ${this.formatTime(itinerary.endTime)}, ${formatRoutingDuration(itinerary.duration)}, ${transfers}, ${formatRoutingDistance(itinerary.walkingDistance)} a pé${confidenceText}${warningText}`;
  }

  itineraryTimeConfidenceLabel(itinerary: RoutingItinerary): string {
    const hasEstimatedTransitTime = itinerary.legs.some((leg) =>
      leg.mode !== 'WALK' && leg.estimatedTimetable && !leg.realTime,
    );
    return hasEstimatedTransitTime ? 'Horário estimado' : '';
  }

  itineraryLiveWarning(itinerary: RoutingItinerary): string {
    const statuses = itinerary.legs.map((leg) => leg.liveInfo?.status);
    if (statuses.includes('Paralisada')) return 'Paralisação informada';
    if (statuses.includes('OperacaoEncerrada')) return 'Operação encerrada informada';
    return statuses.some((status) => status && status !== 'OperacaoNormal' && status !== 'DadosIndisponiveis')
      ? 'Alerta de operação nesta rota' : '';
  }

  itinerarySequence(itinerary: RoutingItinerary): ItinerarySequenceSegment[] {
    const segments: ItinerarySequenceSegment[] = [];
    const transitLegs = itinerary.legs.filter((leg) => leg.mode !== 'WALK');
    if (transitLegs.length === 0) return [{ kind: 'walk', label: 'A pé' }];

    for (const leg of itinerary.legs) {
      if (leg.mode === 'WALK') {
        if (
          leg.walkKind === 'TRANSFER' &&
          segments[segments.length - 1]?.kind !== 'walk'
        ) {
          segments.push({ kind: 'walk', label: 'caminhada' });
        }
        continue;
      }

      const lineLabel = leg.mode === 'RAIL'
        ? leg.railGuidance?.lineCode?.trim() || leg.routeShortName?.trim()
        : leg.routeShortName?.trim();
      const segment: ItinerarySequenceSegment = lineLabel
        ? { kind: 'line', label: lineLabel, leg }
        : {
            kind: 'mode',
            leg,
            label: leg.mode === 'BUS' ? 'Ônibus' : 'Trem e metrô',
          };
      const previous = segments[segments.length - 1];
      const isInterlinedContinuation = previous?.kind === segment.kind &&
        previous.label === segment.label &&
        leg.interlineWithPreviousLeg === true;
      if (!isInterlinedContinuation) {
        segments.push(segment);
      }
    }

    return segments;
  }

  formatTime(value: string): string {
    return formatJourneyTime(value, this.requestedDepartureTime() ?? this.plan()?.generatedAt, this.cityContext.city());
  }

  formatDuration(seconds: number): string {
    return formatRoutingDuration(seconds);
  }

  formatDistance(meters: number): string {
    return formatRoutingDistance(meters);
  }

  itineraryCountLabel(count: number): string {
    return count === 1 ? '1 rota encontrada' : `${count} rotas encontradas`;
  }

  itineraryCountShortLabel(count: number): string {
    return count === 1 ? '1 rota' : `${count} rotas`;
  }

  locationLabel(value: JourneyAddressControlValue): string {
    return typeof value === 'string' ? value : value.label;
  }

  editJourney(): void {
    this.isEditing.set(true);
    afterNextRender(() => {
      this.resetPanelBodyScroll();
      this.originField()?.focus();
    }, { injector: this.injector });
  }

  showInstructions(itinerary: RoutingItinerary): void {
    this.selectItinerary(itinerary);
    this.viewingInstructions.set(true);
    this.mapPanel.setSnap('expanded');
    this.analytics.track('map-journey-instructions-opened');
    afterNextRender(() => {
      this.resetPanelBodyScroll();
      this.hostElement.nativeElement.querySelector<HTMLElement>('#journey-instructions')
        ?.focus({ preventScroll: true });
    }, { injector: this.injector });
  }

  backToRoutes(): void {
    this.viewingInstructions.set(false);
    this.isEditing.set(false);
    afterNextRender(() => {
      this.resetPanelBodyScroll();
      const option = this.hostElement.nativeElement.querySelector<HTMLElement>('.itinerary-option.is-selected');
      option?.focus({ preventScroll: true });
      option?.scrollIntoView?.({ block: 'nearest' });
    }, { injector: this.injector });
  }

  private resetPanelBodyScroll(): void {
    const panelBody = this.hostElement.nativeElement.closest('.map-panel__body');
    if (panelBody) panelBody.scrollTop = 0;
  }

  private invalidatePlan(preserveAddressChoiceSubmit = false): void {
    if (!preserveAddressChoiceSubmit) this.continueSubmitAfterAddressChoice = false;
    this.cancelRequest();
    this.viewingInstructions.set(false);
    this.search.clearResults();
  }

  cancelSearch(): void {
    this.continueSubmitAfterAddressChoice = false;
    this.cancelRequest();
    this.addressResolutionAnnouncement.set('Busca cancelada. Os locais foram mantidos.');
  }

  clearJourney(): void {
    this.cancelSearch();
    this.locationRequestRevision++;
    this.isRequestingLocation.set(false);
    this.locationError.set('');
    this.showValidation.set(false);
    this.viewingInstructions.set(false);
    this.session.clear();
    this.isEditing.set(false);
    this.routeLayer.clear();
    afterNextRender(() => {
      this.resetPanelBodyScroll();
      this.originField()?.focus();
    }, { injector: this.injector });
  }

  private cancelRequest(): void {
    this.requestRevision++;
    this.addressResolutionAnnouncement.set('');
    this.activeResolution?.unsubscribe();
    this.activeResolution = null;
    this.search.cancel();
    this.isResolvingAddresses.set(false);
  }
}
