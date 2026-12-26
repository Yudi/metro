import { isPlatformBrowser } from '@angular/common';
import { Injectable, PLATFORM_ID, computed, effect, inject, signal } from '@angular/core';
import { FormControl } from '@angular/forms';
import {
  applyRoutingBusAlternative,
  distinctRoutingDepartures,
  latestRoutingDeparture,
  selectDistinctRoutingItineraries,
  summarizeRoutingItinerary,
} from '@metro/shared/routing-contracts';
import { timer } from 'rxjs';
import { JourneyRouteLayerService } from './journey-route-layer.service';
import type {
  RoutingLocation,
  RoutingPlan,
  RoutingPreference,
  RoutingTransitMode,
} from '@metro/shared/routing-contracts';

/** In-memory state for the current map visit, shared across panel replacements. */
@Injectable({ providedIn: 'root' })
export class JourneyPlannerSessionService {
  readonly originControl = new FormControl<RoutingLocation | string>('', { nonNullable: true });
  readonly destinationControl = new FormControl<RoutingLocation | string>('', { nonNullable: true });
  readonly departureControl = new FormControl('', { nonNullable: true });
  readonly origin = signal<RoutingLocation | null>(null);
  readonly destination = signal<RoutingLocation | null>(null);
  readonly modes = signal<readonly RoutingTransitMode[]>(['BUS', 'RAIL']);
  readonly preference = signal<RoutingPreference>('EARLIEST_ARRIVAL');
  readonly departureMode = signal<'NOW' | 'SCHEDULED'>('NOW');
  readonly requestedDepartureTime = signal<string | null>(null);
  readonly hasSearched = signal(false);
  readonly plan = signal<RoutingPlan | null>(null);
  readonly hasSearchError = signal(false);
  readonly selectedItineraryId = signal<string | null>(null);
  readonly selectedBusAlternativeIds = signal<Record<string, string>>({});

  private readonly departures = computed(() =>
    distinctRoutingDepartures(this.plan()?.itineraries ?? []),
  );
  readonly orderedItineraries = computed(() =>
    selectDistinctRoutingItineraries(this.departures(), this.preference()),
  );
  readonly selectedOriginalItinerary = computed(() =>
    this.orderedItineraries().find(
      (item) => item.id === this.selectedItineraryId(),
    ) ?? null,
  );
  readonly selectedItinerary = computed(() => {
    const itinerary = this.selectedOriginalItinerary();
    if (!itinerary) return null;
    const selectedAlternatives = this.selectedBusAlternativeIds();
    let hasSelectedAlternative = false;
    const legs = itinerary.legs.map((leg) => {
      const alternativeId = selectedAlternatives[leg.id];
      const alternative = leg.busAlternatives?.find(
        (item) => item.id === alternativeId,
      );
      if (!alternative) return leg;
      hasSelectedAlternative = true;
      return applyRoutingBusAlternative(leg, alternative);
    });
    return hasSelectedAlternative
      ? summarizeRoutingItinerary(itinerary, legs)
      : itinerary;
  });

  private readonly currentTime = signal(Date.now());
  readonly isPlanStale = computed(() => {
    if (this.departureMode() !== 'NOW' || !this.plan()) return false;
    const itinerary = this.selectedItinerary();
    const departure = itinerary ? latestRoutingDeparture(itinerary) : null;
    const requested = this.requestedDepartureTime();
    const now = this.currentTime();
    return departure !== null
      ? departure <= now
      : !!requested && Date.parse(requested) < now - 5 * 60_000;
  });

  constructor() {
    if (!isPlatformBrowser(inject(PLATFORM_ID))) return;
    const layer = inject(JourneyRouteLayerService);
    // The map can keep showing a journey after the planner panel closes.
    effect((onCleanup) => {
      if (!this.plan() || this.departureMode() !== 'NOW') return;
      if (this.isPlanStale()) layer.clear();
      const clock = timer(15_000, 15_000).subscribe(() => this.updateTime());
      onCleanup(() => clock.unsubscribe());
    });
  }

  updateTime(): void {
    this.currentTime.set(Date.now());
  }

  clear(): void {
    this.originControl.reset('');
    this.destinationControl.reset('');
    this.departureControl.reset('');
    this.origin.set(null);
    this.destination.set(null);
    this.modes.set(['BUS', 'RAIL']);
    this.preference.set('EARLIEST_ARRIVAL');
    this.departureMode.set('NOW');
    this.requestedDepartureTime.set(null);
    this.hasSearched.set(false);
    this.plan.set(null);
    this.hasSearchError.set(false);
    this.selectedItineraryId.set(null);
    this.selectedBusAlternativeIds.set({});
  }
}
