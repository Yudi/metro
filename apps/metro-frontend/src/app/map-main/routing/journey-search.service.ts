import { Injectable, inject, signal } from '@angular/core';
import type { RoutingRequest } from '@metro/shared/routing-contracts';
import { finalize, Subscription, timer } from 'rxjs';
import { JourneyPlannerSessionService } from './journey-planner-session.service';
import { JourneyPlanningService } from './journey-planning.service';
import { JourneyRouteLayerService } from './journey-route-layer.service';
import { AnalyticsService } from '../../shared/services/analytics.service';

/** Requests belong to the open panel. Completed plans belong to the map session. */
@Injectable()
export class JourneySearchService {
  private readonly session = inject(JourneyPlannerSessionService);
  private readonly planning = inject(JourneyPlanningService);
  private readonly layer = inject(JourneyRouteLayerService);
  private readonly analytics = inject(AnalyticsService);
  private active?: Subscription;

  readonly isSearching = signal(false);
  readonly isSlowSearch = signal(false);

  start(request: RoutingRequest, onResult: () => void): void {
    this.cancel();
    this.clearResults();
    const session = this.session;
    session.requestedDepartureTime.set(request.departureTime ?? new Date().toISOString());
    this.isSearching.set(true);
    this.analytics.track('map-journey-search-started', {
      bus: request.modes.includes('BUS'),
      rail: request.modes.includes('RAIL'),
      scheduled: Boolean(request.departureTime),
      preference: request.preference,
    });
    const slow = timer(10_000).subscribe(() => this.isSlowSearch.set(true));
    this.active = this.planning.plan(request).pipe(
      finalize(() => {
        slow.unsubscribe();
        this.isSlowSearch.set(false);
        this.isSearching.set(false);
      }),
    ).subscribe({
      next: (plan) => {
        this.analytics.track('map-journey-search-finished', {
          outcome: plan.status,
          itineraryCount: plan.itineraries.length,
        });
        session.updateTime();
        session.plan.set(plan);
        session.selectedItineraryId.set(session.orderedItineraries()[0]?.id ?? null);
        const selected = session.selectedItinerary();
        if (plan.status === 'OK' && selected && !session.isPlanStale()) {
          this.layer.showItinerary(selected);
        }
        onResult();
      },
      error: () => {
        this.analytics.track('map-journey-search-finished', { outcome: 'ERROR' });
        session.hasSearchError.set(true);
        onResult();
      },
    });
  }

  cancel(): void {
    this.active?.unsubscribe();
    this.active = undefined;
  }

  clearResults(): void {
    this.session.plan.set(null);
    this.session.selectedItineraryId.set(null);
    this.session.selectedBusAlternativeIds.set({});
    this.session.hasSearchError.set(false);
    this.layer.clear();
  }
}
