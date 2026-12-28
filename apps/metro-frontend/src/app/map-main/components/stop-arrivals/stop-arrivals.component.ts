import { CityContextService } from '@metro/shared/cities/angular';
import { SkeletonComponent } from '../../../shared/components/skeleton/skeleton.component';
import { BusInformationComponent } from '../bus-information/bus-information.component';
import { routeNoticeView } from '../bus-information/bus-notice-view';
import { getRouteColor, getRouteTextColor } from '../../geography/transit-utils';
import {
  BusInformationService,
  BusNoticesResult,
} from '../bus-information/bus-information.service';
import {
  ChangeDetectionStrategy,
  Component,
  input,
  inject,
  effect,
  signal,
  output,
  computed,
} from '@angular/core';

import { NgOptimizedImage, NgTemplateOutlet } from '@angular/common';
import { MatTooltipModule } from '@angular/material/tooltip';
import { MatExpansionModule } from '@angular/material/expansion';
import { MatCardModule } from '@angular/material/card';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressSpinnerModule } from '@angular/material/progress-spinner';
import { MatButtonModule } from '@angular/material/button';
import type {
  BusRouteGraphQL,
  BusStopGraphQL,
  RouteRailConnectionDirectionGraphQL,
  RouteRailConnectionGraphQL,
  RouteRailConnectionStationGraphQL,
  ScheduledBusDepartureGraphQL,
} from '../../geography/geography-graphql.service';
import { GeographyGraphQLService } from '../../geography/geography-graphql.service';
import {
  RealtimeWebsocketService,
  type LineWithVehicles,
  type StopArrivalUpdate,
  type VehiclePosition,
} from '../../realtime/realtime-websocket.service';
import {
  busAgencyForRoute,
  busRouteAgencyLabel,
  formatScheduledBusDepartureTime,
  getScheduledStopAgency,
  groupScheduledBusDepartures,
  getLineCodesFromColorNames,
  getLineColors,
  getBusRouteIdentity,
  getRealtimeStopCode,
  hasScheduledStopData,
  hasScheduledDepartures,
  getOlhoVivoDestination,
  sortBusRoutesByAgency,
  supportsBusPredictions,
} from '@metro/shared/utils';

import {
  VISIBLE_VEHICLE_COUNT,
  findRailConnectionByShortName,
  findRouteForArrivalLine,
  formatStationDistance,
  getAgencyLogo,
  getArrivalLineKey,
  getHiddenVehicleCount,
  getHiddenVehiclesLabel,
  getMinutesUntilArrival,
  getNextArrivalEstimate,
  getStationSpacing,
  getRailDirectionForLine,
  getRailDirections,
  getRouteFareLabel,
  getScheduledDepartureKey,
  getUniqueRouteIds,
  getVisibleVehicles,
  normalizeRouteCode,
  sortArrivalLinesByRouteOrder,
} from './stop-arrivals-view.utils';

const ROUTE_LOADING_MESSAGE_DELAY_MS = 250;

@Component({
  selector: 'app-stop-arrivals',
  imports: [
    SkeletonComponent,
    NgOptimizedImage,
    NgTemplateOutlet,
    BusInformationComponent,
    MatExpansionModule,
    MatTooltipModule,
    MatCardModule,
    MatIconModule,
    MatProgressSpinnerModule,
    MatButtonModule,
  ],
  templateUrl: './stop-arrivals.component.html',
  styleUrls: [
    './_stop-arrivals-base.scss',
    './_stop-arrivals-schedule.scss',
    './_stop-arrivals-realtime.scss',
    './_stop-arrivals-rail.scss',
    './_stop-arrivals-responsive.scss',
    './_stop-arrivals-rail-heading.scss',
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StopArrivalsComponent {
  private readonly city = inject(CityContextService).city;
  stop =
    input.required<
      Omit<BusStopGraphQL, 'id' | 'latitude' | 'longitude' | 'isSubwayStation'>
    >();
  routes = input<BusRouteGraphQL[]>([]);
  readonly routeListOnly = input(false);
  readonly routesLoading = input(false);
  readonly routesError = input(false);
  protected readonly showRoutesLoading = signal(false);
  readonly railConnectionsOverride = input<RouteRailConnectionGraphQL[] | null>(null);
  readonly railConnectionsPending = input(false);
  readonly railConnectionsFailed = input(false);
  selectedRoutes = input<Set<string>>(new Set());
  showMapActions = input(false);
  compact = input(false);
  readonly embedded = input(false);
  selectedRouteKey = input<string | null>(null);
  selectedRouteKeys = input<string[]>([]);
  selectRoute = output<string>();

  private readonly busInformation = inject(BusInformationService);
  readonly busNotices = signal<BusNoticesResult | null>(null);
  readonly noticesUnavailable = signal(false);
  readonly noticeRouteCodes = computed(
    () =>
      [
        ...new Set(
          this.routes()
            .filter((route) => supportsBusPredictions(route, this.city()))
            .flatMap((route) => {
              const code = route.shortName.trim().toUpperCase();
              return busAgencyForRoute(route, this.city())?.noticeCode?.test(code) ? [code] : [];
            }),
        ),
      ].sort(),
    {
      equal: (a, b) => a.join('|') === b.join('|'),
    },
  );
  readonly noticesByRoute = computed(
    () =>
      new Map(
        this.noticeRouteCodes().map((code) => [
          code,
          (this.busNotices()?.notices ?? [])
            .filter((notice) => notice.routes.includes(code))
            .map((notice) => routeNoticeView(notice, code)),
        ]),
      ),
  );
  private realtimeService = inject(RealtimeWebsocketService);
  private geographyService = inject(GeographyGraphQLService);

  arrivals = signal<StopArrivalUpdate | undefined>(undefined);
  isLoading = signal(true);
  railConnections = signal<Map<string, RouteRailConnectionGraphQL>>(new Map());
  railConnectionsLoading = signal(false);
  railConnectionsError = signal(false);
  scheduledDepartures = signal<ScheduledBusDepartureGraphQL[]>([]);
  scheduledDeparturesLoading = signal(false);
  scheduledDeparturesError = signal(false);
  expandedRoutes = signal<Set<string>>(new Set());
  readonly expandedScheduleRoutes = signal<Set<string>>(new Set());
  expandedArrivalLines = signal<Set<string>>(new Set());

  readonly displayRoutes = computed(() =>
    sortBusRoutesByAgency(this.routes(), this.city()).map((route) => ({
      ...route,
      color: getRouteColor(route),
      textColor: getRouteTextColor(route),
      agencyName: this.formatRouteAgency(route),
      agencyLogo: this.getAgencyLogo(this.formatRouteAgency(route)),
      fareLabel: this.formatRouteFare(route),
      fareMissing: !route.fares?.length,
    })),
  );
  readonly scheduledRows = computed(() =>
    this.scheduledDepartures().filter((departure) => this.isScheduledDepartureSelected(departure)).map((departure) => {
      const route = this.getScheduledDepartureRoute(departure);
      const [timeLabel, dayLabel] = this.formatScheduledDepartureTime(
        departure.departureTime,
      ).split(', ');
      return {
        ...departure,
        destinationLabel: route?.isCircular ? 'Circular' : departure.headsign,
        directionDescription: route?.isCircular ? 'Circular' : `sentido ${departure.headsign}`,
        key: this.getScheduledDepartureKey(departure),
        timeLabel,
        dayLabel,
        color: getRouteColor(route ?? { color: '' }),
        textColor: getRouteTextColor(route ?? { color: '', textColor: '' }),
      };
    }),
  );
  readonly scheduledGroups = computed(() =>
    groupScheduledBusDepartures(this.scheduledRows(), 5,
      (row) => JSON.stringify([row.routeId, row.directionId, row.headsign]),
    ).map((group) => ({
      ...group,
      next: group.departures[0],
      remaining: group.departures.slice(1),
      expanded: this.expandedScheduleRoutes().has(group.routeId),
    })),
  );
  private readonly realtimeStopCode = computed(() => getRealtimeStopCode(this.stop(), this.city()));
  readonly hasRealtimeSupport = computed(() => this.realtimeStopCode() !== null);
  readonly scheduledAgency = computed(() => getScheduledStopAgency(this.stop(), this.city()));

  readonly stationLineBadges = computed(() => {
    const badges = new Map<
      string,
      Array<{ code: number; bg: string; text: string }>
    >();
    for (const connection of this.railConnections().values()) {
      for (const direction of connection.directions) {
        for (const station of direction.stations) {
          badges.set(
            station.id,
            getLineCodesFromColorNames(station.lines).map((code) => ({
              code,
              ...getLineColors(code),
            })),
          );
        }
      }
    }
    return badges;
  });

  readonly arrivalLines = computed(() => {
    const lines = this.arrivals()?.p?.l ?? [];
    const selectedRouteKeys = [
      ...this.selectedRouteKeys(),
      ...(this.selectedRouteKey() ? [this.selectedRouteKey() as string] : []),
    ];

    if (selectedRouteKeys.length === 0) {
      return sortArrivalLinesByRouteOrder(lines, this.routes());
    }

    const normalizedSelections = new Set(
      selectedRouteKeys.map((routeKey) => normalizeRouteCode(routeKey)),
    );

    return sortArrivalLinesByRouteOrder(
      lines.filter((line) => {
        const route = findRouteForArrivalLine(line, this.routes());

        return Boolean(
          route &&
            normalizedSelections.has(
              normalizeRouteCode(getBusRouteIdentity(route)),
            ),
        );
      }),
      this.routes(),
    );
  });

  readonly routeRows = computed(() => {
    const arrivalsByRoute = new Map<string, LineWithVehicles[]>();
    for (const line of this.arrivalLines()) {
      const route = findRouteForArrivalLine(line, this.routes());
      if (!route) continue;
      const key = this.getRouteKey(route);
      const lines = arrivalsByRoute.get(key) ?? [];
      lines.push(line);
      arrivalsByRoute.set(key, lines);
    }

    return this.displayRoutes().map((route) => {
      const arrivals = arrivalsByRoute.get(this.getRouteKey(route)) ?? [];
      return {
        route,
        arrivals,
        nextArrival: getNextArrivalEstimate(arrivals, this.city().timeZone),
        directionLabel: this.getRouteDirectionLabel(route, arrivals),
        schedules: this.scheduledGroups().filter((group) => {
          const scheduledRoute = this.getScheduledDepartureRoute(group.next);
          return scheduledRoute
            ? this.getRouteKey(scheduledRoute) === this.getRouteKey(route)
            : group.next.routeId === route.routeId && route.destination === undefined;
        }),
        notices: this.noticesByRoute().get(normalizeRouteCode(route.shortName)) ?? [],
        directions: this.getRouteDirectionsWithRail(route),
        hasRealtime: supportsBusPredictions(route, this.city()) && this.hasRealtimeSupport(),
        hasSchedules: hasScheduledDepartures(route, this.city()) && !!this.scheduledAgency(),
      };
    });
  });

  private getRouteDirectionLabel(
    route: BusRouteGraphQL,
    arrivals: LineWithVehicles[],
  ): string {
    if (route.isCircular) return 'Circular';
    if (route.destination) return `Sentido ${route.destination}`;

    const directions = this.getRouteConnection(route)?.directions.filter(
      (direction) => route.directionId === undefined || direction.directionId === route.directionId,
    ) ?? [];
    const destinations = [...new Set(
      (directions.length > 0
        ? directions.map((direction) => direction.headsign)
        : arrivals.map((line) => getOlhoVivoDestination(line)))
        .map((destination) => destination.trim())
        .filter(Boolean),
    )];
    if (destinations.length === 0) return 'Sentido não informado';
    return `${destinations.length === 1 ? 'Sentido' : 'Sentidos'} ${destinations.join(' / ')}`;
  }

  constructor() {
    effect((onCleanup) => {
      this.showRoutesLoading.set(false);
      if (!this.routesLoading() || this.routesError() || this.routes().length) return;

      const timeout = setTimeout(
        () => this.showRoutesLoading.set(true),
        ROUTE_LOADING_MESSAGE_DELAY_MS,
      );
      onCleanup(() => clearTimeout(timeout));
    });

    // Read the cached snapshot once for the route set, independently of 30s arrival updates.
    effect((onCleanup) => {
      const codes = this.noticeRouteCodes();
      this.busNotices.set(null);
      this.noticesUnavailable.set(false);
      if (!codes.length) return;
      if (codes.length > 100) {
        this.noticesUnavailable.set(true);
        return;
      }
      const subscription = this.busInformation.notices(codes).subscribe({
        next: (result) => {
          this.busNotices.set(result);
          this.noticesUnavailable.set(result.status === 'UNAVAILABLE');
        },
        error: () => this.noticesUnavailable.set(true),
      });
      onCleanup(() => subscription.unsubscribe());
    });

    // Watch for stop changes and subscribe
    effect((onCleanup) => {
      const realtimeStopCode = this.realtimeStopCode();
      let loadingTimeout: ReturnType<typeof setTimeout> | undefined;
      let releaseStopSubscription: (() => void) | undefined;

      this.arrivals.set(undefined);
      this.isLoading.set(realtimeStopCode !== null);
      this.expandedRoutes.set(new Set());
      this.expandedArrivalLines.set(new Set());

      if (realtimeStopCode) {
        // Subscribe to this stop
        releaseStopSubscription =
          this.realtimeService.subscribeToStop(realtimeStopCode);

        // Set timeout to stop loading state after 10 seconds
        loadingTimeout = setTimeout(() => {
          if (this.isLoading()) {
            this.isLoading.set(false);
          }
        }, 10000);
      }

      onCleanup(() => {
        if (loadingTimeout) {
          clearTimeout(loadingTimeout);
        }

        if (realtimeStopCode) {
          releaseStopSubscription?.();
        }
      });
    });

    // Separate effect to watch for arrival updates
    effect(() => {
      const realtimeStopCode = this.realtimeStopCode();
      if (realtimeStopCode) {
        const allArrivals = this.realtimeService.stopArrivals();
        const stopArrivals = allArrivals.get(realtimeStopCode);
        if (stopArrivals) {
          this.arrivals.set(stopArrivals);
          this.isLoading.set(false);
        }
      }
    });

    effect((onCleanup) => {
      const stop = this.stop();

      this.expandedScheduleRoutes.set(new Set());
      if (!stop?.stopId || !hasScheduledStopData(stop, this.city())) {
        this.scheduledDepartures.set([]);
        this.scheduledDeparturesLoading.set(false);
        this.scheduledDeparturesError.set(false);
        return;
      }

      this.scheduledDepartures.set([]);
      this.scheduledDeparturesLoading.set(true);
      this.scheduledDeparturesError.set(false);

      const subscription = this.geographyService
        .getScheduledBusDepartures(stop.stopId, 5)
        .subscribe({
          next: (departures) => {
            this.scheduledDepartures.set(departures);
            this.scheduledDeparturesLoading.set(false);
          },
          error: () => {
            this.scheduledDepartures.set([]);
            this.scheduledDeparturesLoading.set(false);
            this.scheduledDeparturesError.set(true);
          },
        });

      onCleanup(() => subscription.unsubscribe());
    });

    effect((onCleanup) => {
      const connections = this.railConnectionsOverride();
      const pending = this.railConnectionsPending();
      const failed = this.railConnectionsFailed();
      if (connections !== null || pending || failed) {
        this.setRailConnections(connections ?? []);
        this.railConnectionsLoading.set(pending);
        this.railConnectionsError.set(failed);
        return;
      }

      const stop = this.stop();
      const routeIds = getUniqueRouteIds(this.routes());

      if (!stop?.stopId || routeIds.length === 0) {
        this.railConnections.set(new Map());
        this.railConnectionsLoading.set(false);
        this.railConnectionsError.set(false);
        return;
      }

      this.railConnectionsLoading.set(true);
      this.railConnectionsError.set(false);

      const subscription = this.geographyService
        .getRouteRailConnectionsForStop(stop.stopId, routeIds)
        .subscribe({
          next: (connections) => {
            this.setRailConnections(connections);
            this.railConnectionsLoading.set(false);
          },
          error: () => {
            this.railConnections.set(new Map());
            this.railConnectionsLoading.set(false);
            this.railConnectionsError.set(true);
          },
        });

      onCleanup(() => subscription.unsubscribe());
    });
  }

  private setRailConnections(connections: RouteRailConnectionGraphQL[]): void {
    const connectionMap = new Map<string, RouteRailConnectionGraphQL>();
    for (const connection of connections) {
      connectionMap.set(connection.routeId, connection);
      if (supportsBusPredictions(connection, this.city())) {
        connectionMap.set(connection.routeShortName, connection);
      }
    }
    this.railConnections.set(connectionMap);
  }

  /**
   * Format arrival time (HH:mm)
   */
  formatArrivalTime(time: string): string {
    return time;
  }

  /**
   * Calculate minutes until arrival
   */
  getMinutesUntilArrival(arrivalTime: string): string {
    return getMinutesUntilArrival(arrivalTime, this.city().timeZone);
  }

  /**
   * Format update time
   */
  formatUpdateTime(time: string): string {
    return time;
  }

  /**
   * Check if component should show data
   */
  hasArrivals(): boolean {
    return this.arrivalLines().length > 0;
  }

  getVisibleVehicles(line: LineWithVehicles): VehiclePosition[] {
    return getVisibleVehicles(line, this.isArrivalLineExpanded(line));
  }

  hasHiddenVehicles(line: LineWithVehicles): boolean {
    return line.vs.length > VISIBLE_VEHICLE_COUNT;
  }

  getHiddenVehicleCount(line: LineWithVehicles): number {
    return getHiddenVehicleCount(line);
  }

  getHiddenVehiclesLabel(line: LineWithVehicles): string {
    return getHiddenVehiclesLabel(line);
  }

  isArrivalLineExpanded(line: LineWithVehicles): boolean {
    return this.expandedArrivalLines().has(this.getArrivalLineKey(line));
  }

  toggleArrivalLineVehicles(line: LineWithVehicles): void {
    const key = this.getArrivalLineKey(line);
    const expanded = new Set(this.expandedArrivalLines());

    if (expanded.has(key)) {
      expanded.delete(key);
    } else {
      expanded.add(key);
    }

    this.expandedArrivalLines.set(expanded);
  }

  getLineRouteColor(line: LineWithVehicles): string {
    const route = this.getArrivalColorRoute(line);
    return getRouteColor(route ?? { color: '' });
  }

  getLineRouteTextColor(line: LineWithVehicles): string {
    const route = this.getArrivalColorRoute(line);
    return getRouteTextColor(route ?? { color: '', textColor: '' });
  }

  private getArrivalColorRoute(line: LineWithVehicles): BusRouteGraphQL | undefined {
    // The line keeps its color even when its live destination cannot be matched
    // to a particular indexed direction. Arrival assignment stays conservative.
    return findRouteForArrivalLine(line, this.routes()) ?? this.routes().find(
      (route) => supportsBusPredictions(route, this.city()) &&
        normalizeRouteCode(route.shortName) === normalizeRouteCode(line.c),
    );
  }

  getRouteKey(route: BusRouteGraphQL): string {
    return getBusRouteIdentity(route);
  }

  toggleScheduleRoute(routeId: string): void {
    const expanded = new Set(this.expandedScheduleRoutes());
    if (expanded.has(routeId)) {
      expanded.delete(routeId);
    } else {
      expanded.add(routeId);
    }
    this.expandedScheduleRoutes.set(expanded);
  }

  setRouteExpanded(route: BusRouteGraphQL, isExpanded: boolean): void {
    const key = this.getRouteKey(route);
    const expanded = new Set(this.expandedRoutes());
    if (isExpanded) {
      expanded.add(key);
    } else {
      expanded.delete(key);
    }
    this.expandedRoutes.set(expanded);
  }

  isRouteExpanded(route: BusRouteGraphQL): boolean {
    return this.expandedRoutes().has(this.getRouteKey(route));
  }

  isRouteSelected(route: BusRouteGraphQL): boolean {
    const selectedRoutes = this.selectedRoutes();
    return selectedRoutes.has(getBusRouteIdentity(route));
  }

  showRouteOnMap(event: Event, route: BusRouteGraphQL): void {
    event.stopPropagation();

    if (!this.showMapActions() || this.isRouteSelected(route)) {
      return;
    }

    this.selectRoute.emit(this.getRouteKey(route));
  }

  getRouteConnection(
    route: BusRouteGraphQL,
  ): RouteRailConnectionGraphQL | null {
    const byIdentity = this.railConnections().get(route.routeId);
    if (byIdentity) {
      return byIdentity;
    }

    return !supportsBusPredictions(route, this.city())
      ? null
      : (this.railConnections().get(route.shortName) ?? null);
  }

  formatRouteFare(route: BusRouteGraphQL): string | null {
    return getRouteFareLabel(route, this.city());
  }

  formatRouteAgency(route: BusRouteGraphQL): string {
    return busRouteAgencyLabel(route, this.city());
  }

  formatScheduledDepartureTime(departureTime: string): string {
    return formatScheduledBusDepartureTime(departureTime, new Date(), this.city());
  }

  getScheduledDepartureKey(departure: ScheduledBusDepartureGraphQL): string {
    return getScheduledDepartureKey(departure);
  }

  getScheduledDepartureRoute(
    departure: ScheduledBusDepartureGraphQL,
  ): BusRouteGraphQL | undefined {
    return this.routes().find(
      (route) => route.routeId === departure.routeId &&
        (route.directionId === undefined || route.directionId === departure.directionId) &&
        (!route.destination || route.destination.trim().toLocaleUpperCase('pt-BR') === departure.headsign.trim().toLocaleUpperCase('pt-BR')),
    );
  }

  private isScheduledDepartureSelected(departure: ScheduledBusDepartureGraphQL): boolean {
    const keys = [...this.selectedRouteKeys(), ...(this.selectedRouteKey() ? [this.selectedRouteKey() as string] : [])];
    if (keys.length === 0) return true;
    return this.routes().some((route) =>
      route.routeId === departure.routeId &&
      (route.directionId === undefined || route.directionId === departure.directionId) &&
      (!route.destination || route.destination.trim().toLocaleUpperCase('pt-BR') === departure.headsign.trim().toLocaleUpperCase('pt-BR')) &&
      (keys.includes(getBusRouteIdentity(route)) || keys.includes(route.routeId)),
    );
  }

  routeServesRail(route: BusRouteGraphQL): boolean {
    return this.getRouteDirectionsWithRail(route).length > 0;
  }

  getRouteRailStationCount(route: BusRouteGraphQL): number {
    return new Set(this.getRouteDirectionsWithRail(route).flatMap((direction) => direction.stations.map((station) => station.id))).size;
  }

  getRouteDirectionsWithRail(
    route: BusRouteGraphQL,
  ): RouteRailConnectionDirectionGraphQL[] {
    const directions = getRailDirections(this.getRouteConnection(route));
    if (route.destination) {
      const destination = route.destination.trim().toLocaleUpperCase('pt-BR');
      return directions.filter((direction) => direction.headsign.trim().toLocaleUpperCase('pt-BR') === destination);
    }
    return directions.filter((direction) =>
      route.directionId === undefined || direction.directionId === route.directionId,
    );
  }

  getLineRailStations(
    line: LineWithVehicles,
  ): RouteRailConnectionStationGraphQL[] {
    const connection =
      this.railConnections().get(line.c) ??
      findRailConnectionByShortName(this.railConnections(), line.c, this.city());

    if (!connection) {
      return [];
    }

    return getRailDirectionForLine(connection, line)?.stations ?? [];
  }

  getLineDestination(line: LineWithVehicles): string {
    if (findRouteForArrivalLine(line, this.routes())?.isCircular) {
      return 'Circular';
    }
    return getOlhoVivoDestination(line);
  }

  getAgencyLogo(name: string): string | null {
    return getAgencyLogo(name);
  }

  formatStationDistance(
    station: RouteRailConnectionStationGraphQL,
  ): string | null {
    return formatStationDistance(station);
  }

  getArrivalLineKey(line: LineWithVehicles): string {
    return getArrivalLineKey(line);
  }

  getStationSpacing(
    station: RouteRailConnectionStationGraphQL,
    previous?: RouteRailConnectionStationGraphQL,
  ): string | null {
    return getStationSpacing(station, previous);
  }
}
