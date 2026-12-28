import { CityContextService } from '@metro/shared/cities/angular';
import * as dashboardPresentation from './dashboard-presentation';
import { DashboardApiService } from './dashboard-api.service';
import type {
  BusRouteInsight,
  BusRouteGraphQL,
  BusStopInsight,
  BusFavoritesLookupResponse,
  MergedRailStationInsight,
  RailStationInsight,
  RailNextTrainGroup,
  DashboardRailStatus,
} from './dashboard.types';
import { DatePipe, NgOptimizedImage, isPlatformBrowser } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  PLATFORM_ID,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';
import { RouterLink } from '@angular/router';
import { LiteButton, LiteIcon, LiteSectionHeading } from '@metro/shared/lite-ui';
import {
  DashboardFavoriteSelections,
  FavoritesService,
} from '@metro/shared/api';
import { AuthService, authReady, firebaseUser } from '@metro/shared/firebase';
import {
  FavoriteRailLineOption,
  FavoriteList,
  createFavoriteRailLineOptions,
  getRailLineFavorites,
  getRailLineByCode,
  getRailStationIdentityFromFavoriteKey,
  getRailStationIdentityKey,
  getRealtimeStopCode,
  getBusStopIdentityAliases,
  supportsBusPredictions,
  getOlhoVivoDestination,
  groupScheduledBusDepartures,
  hasScheduledStopData,
  getTerminalForDestination,
  NextTrainLineCode,
  encodeBusLineFavorite,
  isBusDirectionFavorite,
  isBusLineFavorite,
  matchBusDirectionFavorite,
  parseBusDirectionFavorite,
  parseBusLineFavorite,
  sortBusRoutesByAgency,
  hasFetchableNextTrain,
  sortRailLineCodes,
  toTitleCase,
  uniqueIds,
} from '@metro/shared/utils';
import { firstValueFrom, forkJoin, map, of } from 'rxjs';
import type { LiteScheduledBusDeparture } from '../../shared/search/lite-search.service';
import {
  formatLiteScheduledDepartureTime,
  formatLiteScheduledServiceTime,
  getLiteScheduledDepartureTooltip,
  getLiteScheduledServiceLocation,
} from '../../shared/search/lite-rail-schedule.utils';
import {
  LiteArrivalLine,
  LiteRealtimeService,
  LiteStopArrivalUpdate,
} from '../../shared/realtime/lite-realtime.service';

type LiteRailScheduledService = NonNullable<
  RailNextTrainGroup['scheduledServices']
>[number];
type LiteRailScheduledDeparture = NonNullable<
  LiteRailScheduledService['followingDepartures']
>[number];

@Component({
  selector: 'app-dashboard',
  imports: [
    DatePipe,
    NgOptimizedImage,
    RouterLink,
    LiteButton,
    LiteIcon,
    LiteSectionHeading,
  ],
  templateUrl: './dashboard.html',
  styleUrls: ['./dashboard.scss', './dashboard-transit.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class Dashboard {
  readonly cityContext = inject(CityContextService);
  private readonly favoritesService = inject(FavoritesService);
  private readonly dashboardApi = inject(DashboardApiService);
  private readonly realtimeService = inject(LiteRealtimeService);
  private readonly platformId = inject(PLATFORM_ID);
  private readonly authService = inject(AuthService);
  private favoriteSnapshotKey = '';
  private dataGeneration = 0;
  private refreshQueued = false;

  readonly loading = signal(false);
  readonly authReady = authReady;
  readonly firebaseUser = firebaseUser;
  readonly authOperationPending = signal(false);
  readonly authError = signal<string | null>(null);
  readonly error = signal<string | null>(null);
  readonly lastLoadedAt = signal<Date | null>(null);
  readonly favorites = signal<FavoriteList | null>(null);
  readonly dashboardSelections = signal<DashboardFavoriteSelections | null>(
    null,
  );
  readonly busRoutesById = signal(new Map<string, BusRouteInsight>());
  readonly busStopsById = signal(new Map<string, BusStopInsight>());
  readonly busRoutesByStopId = signal(new Map<string, BusRouteGraphQL[]>());
  readonly busArrivalsByStopId = signal(
    new Map<string, LiteStopArrivalUpdate>(),
  );
  readonly busSchedulesByStopId = signal(
    new Map<string, LiteScheduledBusDeparture[]>(),
  );
  readonly scheduledGroupsByStopId = computed(
    () =>
      new Map(
        [...this.busSchedulesByStopId()].map(([stopId, departures]) => [
          stopId,
          groupScheduledBusDepartures(
            this.filterScheduledDestinations(stopId, departures).map((departure) => ({
              ...departure,
              timeParts: this.getScheduledDepartureTimeParts(
                departure.departureTime,
              ),
            })), 5,
            (departure) => JSON.stringify([departure.routeId, departure.directionId, departure.headsign]),
          ),
        ]),
      ),
  );
  readonly expandedScheduledRoutes = signal<Set<string>>(new Set());
  readonly mergedRailStations = signal<MergedRailStationInsight[]>([]);
  readonly railStatus = signal<DashboardRailStatus | null>(null);
  readonly nextTrainGroups = signal<RailNextTrainGroup[]>([]);

  readonly busRoutes = computed(() =>
    sortBusRoutesByAgency([...this.busRoutesById().values()]),
  );
  readonly busStops = computed(() => [...this.busStopsById().values()]);

  readonly loadingRows = computed(() => {
    const favorites = this.favorites();
    if (!favorites) return [1, 2, 3];
    const count = favorites.busStop.length + favorites.busRoute.length +
      favorites.railStation.length + favorites.railLine.length;
    return Array.from({ length: Math.min(count, 6) });
  });

  readonly hasRelevantFavorites = computed(() => {
    const favorites = this.favorites();

    return Boolean(
      favorites &&
        (favorites.busStop.length > 0 ||
          favorites.busRoute.length > 0 ||
          favorites.railStation.length > 0 ||
          favorites.railLine.length > 0),
    );
  });

  readonly railStations = computed(() => {
    const favorites = this.favorites();
    if (!favorites) {
      return [];
    }

    const groups = new Map<string, RailStationInsight>();
    const mergedByName = new Map(
      this.mergedRailStations().map((station) => [
        getRailStationIdentityKey(station.name),
        station,
      ]),
    );

    for (const id of uniqueIds(favorites.railStation)) {
      const stableIdentity = getRailStationIdentityFromFavoriteKey(id);

      if (!stableIdentity) {
        continue;
      }

      const mergedStation = mergedByName.get(stableIdentity);
      const stationName = toTitleCase(mergedStation?.name ?? stableIdentity);
      const lines = createFavoriteRailLineOptions(
        mergedStation?.lines ?? [],
        stationName,
      );
      groups.set(id, {
        key: id,
        name: stationName,
        lineCodes: sortRailLineCodes(lines.map((line) => line.lineCode)),
        lines,
      });
    }

    return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
  });

  readonly railLineFavorites = computed(() => {
    const favorites = this.favorites();
    if (!favorites) {
      return [];
    }

    return getRailLineFavorites(favorites.railLine);
  });

  readonly railStatusCodes = computed(() => {
    const codes = new Set<number>();

    for (const line of this.railLineFavorites()) {
      codes.add(line.code);
    }

    for (const station of this.railStations()) {
      for (const line of this.getSelectedRailLines(station)) {
        codes.add(line.lineCode);
      }
    }

    return sortRailLineCodes([...codes]);
  });

  readonly favoriteRailStatuses = computed(() => {
    const statusMap = new Map(
      this.railStatus()?.lines.map((line) => [line.code, line]) ?? [],
    );

    return this.railStatusCodes().map((code) => ({
      code,
      line: getRailLineByCode(code),
      status: statusMap.get(code),
    }));
  });

  readonly favoriteSpecialRailStatuses = computed(() => {
    const favoriteCodes = new Set(this.favorites()?.railLine ?? []);
    return (this.railStatus()?.specialLines ?? []).filter((line) =>
      favoriteCodes.has(line.code),
    );
  });

  constructor() {
    effect(() => {
      const favorites = this.favoritesService.favorites();
      const selections = this.favoritesService.dashboardSelections();
      const snapshotKey = JSON.stringify({ favorites, selections });

      this.favorites.set(favorites);
      this.dashboardSelections.set(selections);
      if (
        isPlatformBrowser(this.platformId) &&
        snapshotKey !== this.favoriteSnapshotKey
      ) {
        this.favoriteSnapshotKey = snapshotKey;
        this.dataGeneration += 1;
        queueMicrotask(() => this.requestDashboardRefresh());
      }
    });
  }

  async refreshDashboard(): Promise<void> {
    if (!isPlatformBrowser(this.platformId) || this.loading()) {
      return;
    }

    this.loading.set(true);
    this.error.set(null);
    const generation = this.dataGeneration;

    try {
      const favorites = this.favorites();
      if (!favorites) {
        return;
      }

      if (!this.hasRelevantFavorites()) {
        this.clearRemoteData();
        this.lastLoadedAt.set(new Date());
        return;
      }

      await this.loadDashboardData(favorites, generation);
      if (generation === this.dataGeneration) {
        this.lastLoadedAt.set(new Date());
      }
    } catch {
      this.error.set('Não foi possível carregar o painel agora.');
    } finally {
      this.loading.set(false);
      if (this.refreshQueued) {
        this.refreshQueued = false;
        queueMicrotask(() => this.requestDashboardRefresh());
      }
    }
  }

  async loginGoogle(): Promise<void> {
    if (this.authOperationPending()) {
      return;
    }

    this.authOperationPending.set(true);
    this.authError.set(null);
    const result = await this.authService.loginGoogle();
    if (!result.success && result.reason === 'failed') {
      this.authError.set(
        'Não foi possível entrar com o Google. Tente novamente.',
      );
    }
    this.authOperationPending.set(false);
  }

  async logout(): Promise<void> {
    if (this.authOperationPending()) {
      return;
    }

    this.authOperationPending.set(true);
    this.authError.set(null);
    const result = await this.authService.logout();
    if (!result.success && result.reason === 'failed') {
      this.authError.set('Não foi possível sair agora. Tente novamente.');
    }
    this.authOperationPending.set(false);
  }

  private requestDashboardRefresh(): void {
    if (this.loading()) {
      this.refreshQueued = true;
      return;
    }

    void this.refreshDashboard();
  }

  getSelectedBusRoutes(stopId: string): BusRouteGraphQL[] {
    const routes = this.busRoutesByStopId().get(stopId) ?? [];
    const selections = this.dashboardSelections()?.busStopRoutes ?? {};
    const aliasIds = (this.favorites()?.busStop ?? []).filter(
      (favoriteId) =>
        favoriteId !== stopId &&
        this.busStopsById().get(favoriteId)?.stopId === stopId,
    );
    const hasSavedSelection =
      selections[stopId] !== undefined ||
      aliasIds.some((favoriteId) => selections[favoriteId] !== undefined);
    const savedKeys =
      selections[stopId] ??
      aliasIds.flatMap((favoriteId) => selections[favoriteId] ?? []);
    const selectedRouteKeys = hasSavedSelection
      ? savedKeys
      : routes.map((route) => this.getBusRouteSelectionKey(route));
    const selectedRouteKeySet = new Set(selectedRouteKeys);

    return routes.filter(
      (route) =>
        selectedRouteKeySet.has(this.getBusRouteSelectionKey(route)) ||
        selectedRouteKeySet.has(route.routeId) ||
        this.hasMatchingSavedDirection(route, selectedRouteKeys, routes),
    );
  }

  getSelectedRailLines(station: RailStationInsight): FavoriteRailLineOption[] {
    const selectedLineIds =
      this.dashboardSelections()?.railStationLines[station.key] ??
      station.lines.map((line) => line.id);
    const selectedLineIdSet = new Set(selectedLineIds);

    return station.lines.filter((line) => selectedLineIdSet.has(line.id));
  }

  readonly routeColor = dashboardPresentation.routeColor;

  readonly routeTextColor = dashboardPresentation.routeTextColor;

  readonly lineName = dashboardPresentation.lineName;

  readonly lineColor = dashboardPresentation.lineColor;

  readonly lineTextColor = dashboardPresentation.lineTextColor;

  readonly formatLineLabel = dashboardPresentation.formatLineLabel;

  readonly formatTrainTime = dashboardPresentation.formatTrainTime;

  getScheduledRailTime(service: LiteRailScheduledService): string {
    return formatLiteScheduledServiceTime(service);
  }

  getScheduledRailDepartureTime(departure: LiteRailScheduledDeparture): string {
    return formatLiteScheduledDepartureTime(departure);
  }

  getScheduledRailLocation(service: LiteRailScheduledService): string {
    return getLiteScheduledServiceLocation(service);
  }

  getScheduledRailDepartureTooltip(
    departure: LiteRailScheduledDeparture,
  ): string {
    return getLiteScheduledDepartureTooltip(departure);
  }

  getRailIntervalLabel(
    group: RailNextTrainGroup,
    service: LiteRailScheduledService,
  ): string | null {
    const direction = this.getRailScheduledDirection(group, service);
    const headway = group.headway?.find(
      (candidate) =>
        candidate.direction === direction ||
        candidate.direction === service.destinationName,
    );
    if (headway) {
      const minutes = Math.round(headway.averageSeconds / 60);
      return minutes < 1 ? '<1 min' : `${minutes} min`;
    }

    return service.intervalLabel?.trim() || null;
  }

  getRailIntervalTooltip(
    group: RailNextTrainGroup,
    service: LiteRailScheduledService,
  ): string {
    const direction = this.getRailScheduledDirection(group, service);
    return group.headway?.some(
      (candidate) =>
        candidate.direction === direction ||
        candidate.direction === service.destinationName,
    )
      ? 'Intervalo médio observado'
      : 'Horários programados (sem dados em tempo real)';
  }

  private getRailScheduledDirection(
    group: RailNextTrainGroup,
    service: LiteRailScheduledService,
  ): string {
    const lineCode = group.line.nextTrainLineCode;
    if (
      !lineCode ||
      !group.line.stationCode ||
      !service.destinationCode ||
      !this.hasTerminalDirections(lineCode)
    ) {
      return service.destinationName;
    }

    return getTerminalForDestination(
      lineCode,
      group.line.stationCode,
      service.destinationCode,
    );
  }

  private hasTerminalDirections(
    lineCode: string,
  ): lineCode is NextTrainLineCode {
    return lineCode === 'L4' || lineCode === 'L8' || lineCode === 'L9';
  }

  getBusArrivalLines(stopId: string): LiteArrivalLine[] {
    const lines = this.busArrivalsByStopId().get(stopId)?.p?.l ?? [];
    const selectedRoutes = this.getSelectedBusRoutes(stopId);
    if (selectedRoutes.length === 0) {
      return [];
    }

    return lines.filter((line) => {
      return selectedRoutes.some(
        (route) =>
          supportsBusPredictions(route) &&
          route.shortName.trim().toLocaleUpperCase('pt-BR') ===
            line.c.trim().toLocaleUpperCase('pt-BR') &&
          (!route.destination || route.destination.trim().toLocaleUpperCase('pt-BR') ===
            getOlhoVivoDestination(line).trim().toLocaleUpperCase('pt-BR')),
      );
    });
  }

  readonly getBusDestination = dashboardPresentation.getBusDestination;

  getBusScheduledDepartures(stopId: string): LiteScheduledBusDeparture[] {
    return this.filterScheduledDestinations(stopId, this.busSchedulesByStopId().get(stopId) ?? []);
  }

  getScheduledDepartureDestination(
    stopId: string,
    departure: LiteScheduledBusDeparture,
  ): string {
    const headsign = departure.headsign.trim().toLocaleUpperCase('pt-BR');
    const route = this.getSelectedBusRoutes(stopId).find(
      (candidate) =>
        candidate.routeId === departure.routeId &&
        (!candidate.destination ||
          candidate.destination.trim().toLocaleUpperCase('pt-BR') === headsign),
    );

    return route?.isCircular ? 'Circular' : departure.headsign;
  }

  private filterScheduledDestinations(stopId: string, departures: LiteScheduledBusDeparture[]): LiteScheduledBusDeparture[] {
    const routes = this.getSelectedBusRoutes(stopId);
    if (!this.busRoutesByStopId().has(stopId)) return departures;
    return departures.filter((departure) => routes.some((route) =>
      route.routeId === departure.routeId &&
      (!route.destination || route.destination.trim().toLocaleUpperCase('pt-BR') === departure.headsign.trim().toLocaleUpperCase('pt-BR')),
    ));
  }

  getBusScheduledRouteGroups(stopId: string) {
    return this.scheduledGroupsByStopId().get(stopId) ?? [];
  }

  getVisibleScheduledDepartures<
    T extends {
      routeId: string;
      departureTime: string;
    },
  >(
    stopId: string,
    group: { routeId: string; departures: readonly T[] },
  ): readonly T[] {
    return this.isScheduledRouteExpanded(stopId, group.routeId)
      ? group.departures
      : group.departures.slice(0, 1);
  }

  isScheduledRouteExpanded(stopId: string, routeId: string): boolean {
    return this.expandedScheduledRoutes().has(
      this.getScheduledRouteKey(stopId, routeId),
    );
  }

  getScheduledRouteKey(stopId: string, routeId: string): string {
    return `${stopId}:${routeId}`;
  }

  toggleScheduledRoute(stopId: string, routeId: string): void {
    const key = this.getScheduledRouteKey(stopId, routeId);
    const expanded = new Set(this.expandedScheduledRoutes());
    if (expanded.has(key)) {
      expanded.delete(key);
    } else {
      expanded.add(key);
    }
    this.expandedScheduledRoutes.set(expanded);
  }

  getScheduledRouteToggleLabel(
    stopId: string,
    routeId: string,
    count: number,
  ): string {
    return this.isScheduledRouteExpanded(stopId, routeId)
      ? 'Mostrar menos'
      : `Ver ${count} horários`;
  }

  readonly getScheduledDepartureTimeParts =
    dashboardPresentation.getScheduledDepartureTimeParts;

  getBusRouteForScheduledDeparture(
    stopId: string,
    routeId: string,
    directionId?: number,
  ): BusRouteInsight | BusRouteGraphQL | null {
    return (
      this.busRoutesByStopId()
        .get(stopId)
        ?.find(
          (route) =>
            route.routeId === routeId &&
            (directionId === undefined || route.directionId === directionId),
        ) ??
      [...this.busRoutesById().values()].find(
        (route) =>
          route.routeId === routeId &&
          (directionId === undefined || route.directionId === directionId),
      ) ??
      null
    );
  }

  readonly hasScheduledServiceData = dashboardPresentation.hasScheduledServiceData;

  readonly hasBusPredictions =
    dashboardPresentation.hasBusPredictions;

  readonly formatScheduledDepartureTime =
    dashboardPresentation.formatScheduledDepartureTime;

  readonly getScheduledDepartureKey =
    dashboardPresentation.getScheduledDepartureKey;

  readonly routeFareLabel = dashboardPresentation.routeFareLabel;

  readonly routeDisplayId = dashboardPresentation.routeDisplayId;

  readonly getBusRouteAgencyLabel =
    dashboardPresentation.getBusRouteAgencyLabel;

  readonly getBusRouteAgencyKey = dashboardPresentation.getBusRouteAgencyKey;

  readonly getBusStopAgencies = dashboardPresentation.getBusStopAgencies;

  readonly getAgencyLogoPath = dashboardPresentation.getAgencyLogoPath;

  readonly getMinutesUntilArrival =
    dashboardPresentation.getMinutesUntilArrival;

  readonly statusLabelFormat = dashboardPresentation.statusLabelFormat;

  readonly statusTone = dashboardPresentation.statusTone;

  private async loadDashboardData(
    favorites: FavoriteList,
    generation: number,
  ): Promise<void> {
    const routeIds = uniqueIds(favorites.busRoute);
    const stopIds = uniqueIds(favorites.busStop);

    const [busLookup, mergedStations, railStatus] = await firstValueFrom(
      forkJoin([
        this.dashboardApi.fetchBusFavorites(routeIds, stopIds),
        this.dashboardApi.fetchMergedRailStations(),
        this.dashboardApi.fetchRailStatus(),
      ]),
    );

    if (generation !== this.dataGeneration) {
      return;
    }

    await this.applyBusLookup(routeIds, stopIds, busLookup, generation);
    if (generation !== this.dataGeneration) {
      return;
    }
    this.mergedRailStations.set(mergedStations);
    this.railStatus.set(railStatus);

    const [routesByStop, nextTrains] = await firstValueFrom(
      forkJoin([
        this.fetchRoutesForStops(stopIds),
        this.fetchNextTrainsForSelectedStations(),
      ]),
    );
    if (generation !== this.dataGeneration) {
      return;
    }
    for (const stopId of stopIds) {
      if (generation !== this.dataGeneration) {
        return;
      }
      const canonicalStopId =
        this.busStopsById().get(stopId)?.stopId ?? stopId;
      await this.favoritesService.migrateDashboardBusStopRoutes(
        canonicalStopId,
        routesByStop.get(stopId) ?? [],
        canonicalStopId === stopId ? [] : [stopId],
      );
      if (generation !== this.dataGeneration) {
        return;
      }
    }
    const arrivalsByStop = await this.fetchBusArrivals(stopIds);
    const schedulesByStop = await this.fetchBusSchedules(stopIds);
    if (generation !== this.dataGeneration) {
      return;
    }

    this.busRoutesByStopId.set(routesByStop);
    this.nextTrainGroups.set(nextTrains);
    this.busArrivalsByStopId.set(arrivalsByStop);
    this.busSchedulesByStopId.set(schedulesByStop);
  }

  private fetchRoutesForStops(stopIds: string[]) {
    if (stopIds.length === 0) {
      return of(new Map<string, BusRouteGraphQL[]>());
    }

    return forkJoin(
      stopIds.map((stopId) =>
        this.dashboardApi
          .fetchRoutesForStop(this.busStopsById().get(stopId)?.stopId ?? stopId)
          .pipe(
            map((routes) => ({
              stopId,
              resolvedStopId: this.busStopsById().get(stopId)?.stopId ?? stopId,
              routes,
            })),
          ),
      ),
    ).pipe(
      map((entries) => {
        const routesByStop = new Map<string, BusRouteGraphQL[]>();
        for (const entry of entries) {
          routesByStop.set(entry.stopId, entry.routes);
          routesByStop.set(entry.resolvedStopId, entry.routes);
        }
        return routesByStop;
      }),
    );
  }

  private fetchNextTrainsForSelectedStations() {
    const requests = this.railStations().flatMap((station) =>
      this.getSelectedRailLines(station)
        .filter((line) => hasFetchableNextTrain(line))
        .map((line) =>
          this.dashboardApi
            .fetchNextTrains(line.nextTrainLineCode, line.stationCode)
            .pipe(
              map((result) => ({
                key: `${station.key}:${line.id}`,
                stationName: station.name,
                line,
                ...result,
              })),
            ),
        ),
    );

    if (requests.length === 0) {
      return of([]);
    }

    return forkJoin(requests);
  }

  private async fetchBusArrivals(
    stopIds: string[],
  ): Promise<Map<string, LiteStopArrivalUpdate>> {
    const arrivals = await Promise.all(
      stopIds.map(async (stopId) => {
        const stop = this.busStopsById().get(stopId);
        const stopCode = stop ? getRealtimeStopCode(stop) : null;
        return {
          stopId,
          arrival: stopCode
            ? await this.realtimeService.fetchStopArrivalOnce(stopCode)
            : null,
        };
      }),
    );

    return new Map(
      arrivals
        .filter(
          (
            entry,
          ): entry is { stopId: string; arrival: LiteStopArrivalUpdate } =>
            entry.arrival !== null,
        )
        .map((entry) => [entry.stopId, entry.arrival]),
    );
  }

  private async fetchBusSchedules(
    stopIds: string[],
  ): Promise<Map<string, LiteScheduledBusDeparture[]>> {
    const stopsWithSchedules = stopIds.filter((stopId) => {
      const stop = this.busStopsById().get(stopId);
      return stop ? hasScheduledStopData(stop) : false;
    });

    const schedules = await Promise.all(
      stopsWithSchedules.map(async (stopId) => ({
        stopId,
        departures: await this.dashboardApi.fetchScheduledDepartures(stopId),
      })),
    );

    return new Map(schedules.map((entry) => [entry.stopId, entry.departures]));
  }

  private async applyBusLookup(
    routeIds: string[],
    stopIds: string[],
    response: BusFavoritesLookupResponse | null,
    generation: number,
  ): Promise<void> {
    const routes = response && !response.errors?.length
      ? response.data?.multipleBusRoutes ?? []
      : [];
    const routesByFavoriteCode = new Map<string, BusRouteInsight>();
    const routesByRequestedCode = new Map<string, BusRouteInsight[]>();
    for (const route of routes) {
      routesByFavoriteCode.set(route.favoriteCode ?? route.routeId, route);
      const requestedCode = route.requestedCode ?? route.routeId;
      const requestedRoutes = routesByRequestedCode.get(requestedCode) ?? [];
      requestedRoutes.push(route);
      routesByRequestedCode.set(requestedCode, requestedRoutes);
    }

    const migratedLegacyCodes = new Set<string>();
    const preservedLineCodeByRequest = new Map<string, string>();
    for (const code of routeIds) {
      if (generation !== this.dataGeneration) {
        return;
      }
      if (
        !response ||
        response.errors?.length ||
        isBusDirectionFavorite(code)
      ) {
        continue;
      }

      const directions = routesByRequestedCode.get(code) ?? [];
      const directionCodes = directions.flatMap((direction) =>
        direction.favoriteCode && isBusDirectionFavorite(direction.favoriteCode)
          ? [direction.favoriteCode]
          : [],
      );
      if (directions.length === 0 || directionCodes.length !== directions.length) {
        continue;
      }

      try {
        const uniqueDirectionCodes = Array.from(new Set(directionCodes));
        const currentFavorites = new Set(this.favorites()?.busRoute ?? []);
        const alreadyExpanded =
          !currentFavorites.has(code) &&
          uniqueDirectionCodes.every((directionCode) =>
            currentFavorites.has(directionCode),
          );
        let migrated = alreadyExpanded;
        if (!alreadyExpanded && uniqueDirectionCodes.length >= 2) {
          migrated = await this.favoritesService.migrateBusRouteFavorite(
            code,
            uniqueDirectionCodes,
          );
        }

        if (migrated) {
          migratedLegacyCodes.add(code);
          continue;
        }

        const anchor = uniqueDirectionCodes[0];
        if (!anchor) {
          continue;
        }
        let preservedCode = isBusLineFavorite(code) ? code : null;
        if (!preservedCode) {
          const encodedLineCode = encodeBusLineFavorite(anchor);
          if (!encodedLineCode) {
            continue;
          }
          const preserved = await this.favoritesService.preserveBusLineFavorite(
            code,
            anchor,
          );
          const favoritesAfter = new Set(this.favorites()?.busRoute ?? []);
          if (preserved || favoritesAfter.has(encodedLineCode)) {
            preservedCode = encodedLineCode;
          }
        }
        if (preservedCode) {
          preservedLineCodeByRequest.set(code, preservedCode);
        }
      } catch {
        // Keep the whole-line favorite while its direction migration retries.
      }

      if (generation !== this.dataGeneration) {
        return;
      }
    }

    const stopsById = new Map<string, BusStopInsight>();
    for (const stop of response?.data?.multipleBusStops ?? []) {
      const mappedStop = {
        stopId: stop.stopId,
        name: stop.name,
        agencies: stop.agencies,
        routeShortNames: stop.routeShortNames ?? [],
        sourceAgency: stop.sourceAgency,
        sourceId: stop.sourceId,
        platformCode: stop.platformCode,
        mergedStopIds: stop.mergedStopIds,
      } satisfies BusStopInsight;
      for (const alias of getBusStopIdentityAliases(mappedStop)) {
        stopsById.set(alias, mappedStop);
      }
    }

    const nextRoutes = new Map<string, BusRouteInsight>();
    for (const code of routeIds) {
      if (isBusDirectionFavorite(code)) {
        const route = routesByFavoriteCode.get(code);
        nextRoutes.set(
          code,
          route
            ? { ...route, favoriteCode: code }
            : this.missingFavoriteBusRoute(code),
        );
        continue;
      }

      const requestedRoutes = routesByRequestedCode.get(code) ?? [];
      if (migratedLegacyCodes.has(code)) {
        for (const route of requestedRoutes) {
          const favoriteCode = route.favoriteCode;
          if (favoriteCode && isBusDirectionFavorite(favoriteCode)) {
            nextRoutes.set(favoriteCode, { ...route, favoriteCode });
          }
        }
      } else if (requestedRoutes.length > 0) {
        const lineFavoriteCode = preservedLineCodeByRequest.get(code) ?? code;
        nextRoutes.set(lineFavoriteCode, {
          ...requestedRoutes[0],
          favoriteCode: undefined,
          favoriteId: lineFavoriteCode,
          favoriteNotice:
            'Os sentidos desta linha ainda não puderam ser separados.',
        });
      } else {
        const preservedCode = preservedLineCodeByRequest.get(code) ?? code;
        nextRoutes.set(preservedCode, this.missingFavoriteBusRoute(preservedCode));
      }
    }

    this.busRoutesById.set(nextRoutes);
    this.busStopsById.set(
      new Map(
        stopIds.map((id) => [
          id,
          stopsById.get(id) ?? {
            stopId: id,
            name: id,
            routeShortNames: [],
          },
        ]),
      ),
    );
  }

  private getBusRouteSelectionKey(route: BusRouteGraphQL): string {
    return route.favoriteCode ?? route.routeId;
  }

  private hasMatchingSavedDirection(
    route: BusRouteGraphQL,
    savedKeys: string[],
    routes: BusRouteGraphQL[],
  ): boolean {
    const candidates = routes.flatMap((currentRoute) => {
      const identity = parseBusDirectionFavorite(
        currentRoute.favoriteCode ?? '',
      );
      if (!identity || currentRoute.directionId === undefined) {
        return [];
      }
      return [
        {
          ...identity,
          directionId: currentRoute.directionId,
          destination: currentRoute.destination ?? currentRoute.longName,
          sourceAgency: identity.sourceAgency,
          shortName: identity.shortName,
          route: currentRoute,
        },
      ];
    });
    return savedKeys.some(
      (code) =>
        isBusDirectionFavorite(code) &&
        matchBusDirectionFavorite(code, candidates)?.route === route,
    );
  }

  private missingFavoriteBusRoute(code: string): BusRouteInsight {
    const identity =
      parseBusDirectionFavorite(code) ?? parseBusLineFavorite(code);
    const direction = parseBusDirectionFavorite(code);
    return {
      routeId: code,
      favoriteId: code,
      favoriteCode: direction ? code : undefined,
      shortName: identity?.shortName ?? code,
      sourceAgency: identity?.sourceAgency,
      longName: direction ? 'Sentido não encontrado' : 'Linha não encontrada',
    };
  }

  private clearRemoteData(): void {
    this.busRoutesById.set(new Map());
    this.busStopsById.set(new Map());
    this.busRoutesByStopId.set(new Map());
    this.busArrivalsByStopId.set(new Map());
    this.busSchedulesByStopId.set(new Map());
    this.expandedScheduledRoutes.set(new Set());
    this.mergedRailStations.set([]);
    this.railStatus.set(null);
    this.nextTrainGroups.set([]);
  }
}
