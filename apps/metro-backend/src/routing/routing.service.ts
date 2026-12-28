import { transitConfig } from '../cities/transit-city';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  deduplicateRoutingItineraries,
  routingItineraryPattern,
  routingPreferenceUnion,
  latestRoutingDeparture,
  rankRoutingItineraries,
  type RoutingItinerary,
  type RoutingPlan,
  type RoutingRequest,
  type RoutingTransferRule,
} from '@metro/shared/routing-contracts';
import { enrichRoutingRailGuidance } from '@metro/shared/train-composition/data';
import { JourneyPlan, type JourneyPlanInput } from './routing.graphql';
import {
  DEFAULT_UNKNOWN_TRANSFER_BOARDING_SECONDS,
  pruneIncompatibleAdjacentBusAlternatives,
} from './routing.bus-alternatives';
import {
  InvalidMotisResponseError,
  normalizeMotisPlan,
} from './motis-routing.normalizer';
import {
  BACKUP_DISCOVERY_WINDOW_SECONDS,
  DEFAULT_MOTIS_REQUEST_TIMEOUT_MS,
  INITIAL_TRANSFER_FLOOR_MINUTES,
  LOW_WALK_DISCOVERY_SECONDS,
  MotisRoutingClient,
  MotisResponseTooLargeError,
  type MotisRoutingSearchOptions,
} from './motis-routing.client';
import {
  InvalidTransferRulesError,
  MotisTransferRulesLoader,
} from './motis-transfer-rules.loader';
import { ROUTING_LIVE_ENRICHER, type RoutingLiveEnricher } from './routing-live.port';
import { validateJourneyPlanInput } from './routing.validation';
import { BUS_ALTERNATIVES_INCOMPLETE_WARNING } from './motis-routing.limits';
import { validateMotisRoutingTransfers } from './motis-transfer-validation';
import { RoutingRefreshService } from './routing-refresh.service';

// Bound work per backend process, including simultaneous requests from different clients.
const MAX_ACTIVE_SEARCHES = 4;
const OPTIONAL_SEARCH_MS = 10_000;
const MAX_TRANSFER_RETRY_MINUTES = 30;
const UNAVAILABLE_WARNING = 'O planejamento de viagens está temporariamente indisponível.';
const NO_ROUTES_WARNING = 'Não foram encontradas rotas para os locais e meios selecionados.';
const TRANSFER_RULES_WARNING =
  'Algumas opções foram removidas por regras de transferência ou por intervalos muito curtos.';
const DIRECT_WALK_UNAVAILABLE_WARNING =
  'A opção de rota direta a pé está temporariamente indisponível; os resultados de ônibus e trem foram mantidos.';
const RETRY_WARNING =
  'A busca por alternativas com mais tempo de transferência está indisponível; as opções válidas encontradas foram mantidas.';
const LOW_WALK_DISCOVERY_WARNING =
  'Não foi possível buscar todas as opções com menos caminhada.';
const ALTERNATIVES_INCOMPLETE_WARNING =
  'Não foi possível buscar todas as alternativas de transporte.';

@Injectable()
export class RoutingService {
  private activeSearches = 0;
  private readonly logger = new Logger(RoutingService.name);

  constructor(
    private readonly motis: MotisRoutingClient,
    private readonly config: ConfigService,
    private readonly transferRules: MotisTransferRulesLoader,
    @Optional() @Inject(ROUTING_LIVE_ENRICHER) private readonly live?: RoutingLiveEnricher,
    @Optional() private readonly refresh?: RoutingRefreshService,
  ) {}

  get enabled(): boolean {
    return this.config.get<boolean>('ROUTING_ENABLED') === true;
  }

  async plan(input: JourneyPlanInput, signal?: AbortSignal): Promise<JourneyPlan> {
    if (!this.enabled) return this.unavailable();

    const request = validateJourneyPlanInput(input);
    if (signal?.aborted || this.activeSearches >= MAX_ACTIVE_SEARCHES) return this.unavailable();
    void this.refresh?.requestIfNeeded();
    const controller = new AbortController();
    const abort = () => controller.abort(signal?.reason);
    signal?.addEventListener('abort', abort, { once: true });
    const configuredTimeout = Number(this.config.get<number | string>('MOTIS_REQUEST_TIMEOUT_MS'));
    const timeoutMs = Number.isFinite(configuredTimeout) && configuredTimeout > 0
      ? configuredTimeout : DEFAULT_MOTIS_REQUEST_TIMEOUT_MS;
    const timer = setTimeout(
      () => controller.abort(new Error('Routing search timed out.')),
      timeoutMs,
    );
    timer.unref();
    this.activeSearches++;
    try {
      return await this.planRequest(request, controller.signal, !input.departureTime);
    } finally {
      this.activeSearches--;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      controller.abort();
    }
  }

  private async planRequest(request: RoutingRequest, signal: AbortSignal, leavingNow: boolean): Promise<JourneyPlan> {
    let optionalTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      signal.throwIfAborted();
      const rules = await this.transferRules.load();
      signal.throwIfAborted();
      const estimatedFeedTags = this.estimatedFeedTags();
      // Walking is independent. Handle rejection immediately, but never block
      // transit discovery on a slow pedestrian search.
      const optional = new AbortController();
      const discoverySignal = AbortSignal.any([signal, optional.signal]);
      const walking = this.motis.planDirectWalk(request, discoverySignal)
        .then((payload) => normalizeMotisPlan(payload, { request, estimatedFeedTags }))
        .catch(() => undefined);
      const primary = await this.motis.planTransit(
        request, INITIAL_TRANSFER_FLOOR_MINUTES, 0, 0, undefined, signal,
      );
      const firstPlan = normalizeMotisPlan(primary, {
        request,
        estimatedFeedTags,
        transferRules: rules ?? [],
      });
      const transitItineraries = firstPlan.itineraries.filter(hasTransitLeg);
      const firstFiltered = filterTransferRules(transitItineraries, rules);
      const warnings = new Set(firstPlan.warnings);
      const candidates = firstFiltered.accepted;
      let transferRulesFiltered = firstFiltered.removedCount > 0;
      const retry = firstFiltered.retryMinimumSeconds > 0 || firstFiltered.retryBoardingMarginSeconds > 0;
      const defaultBoarding = Math.ceil(DEFAULT_UNKNOWN_TRANSFER_BOARDING_SECONDS / 60);
      const searches = [
        {
          minimum: Math.min(MAX_TRANSFER_RETRY_MINUTES, Math.ceil(firstFiltered.retryMinimumSeconds / 60)),
          boarding: retry ? Math.ceil(firstFiltered.retryBoardingMarginSeconds / 60) : defaultBoarding,
          options: { timetableWindowSeconds: BACKUP_DISCOVERY_WINDOW_SECONDS },
          // A transfer retry can be the only source of a viable backup line.
          signal: retry ? signal : discoverySignal,
          warning: retry ? RETRY_WARNING : ALTERNATIVES_INCOMPLETE_WARNING,
        },
        {
          minimum: INITIAL_TRANSFER_FLOOR_MINUTES,
          boarding: defaultBoarding,
          options: {
            timetableWindowSeconds: BACKUP_DISCOVERY_WINDOW_SECONDS,
            maxPreTransitSeconds: LOW_WALK_DISCOVERY_SECONDS,
            maxPostTransitSeconds: LOW_WALK_DISCOVERY_SECONDS,
          },
          signal: discoverySignal,
          warning: LOW_WALK_DISCOVERY_WARNING,
        },
      ] as const;

      // Keep the full deadline for recovery when there is no usable primary.
      // Merge in query order, regardless of which search finishes first.
      const now = Date.now();
      const hasPrimary = candidates.some((item) => !leavingNow || reachable(item, now));
      if (hasPrimary) {
        optionalTimer = setTimeout(() => optional.abort(), OPTIONAL_SEARCH_MS);
        optionalTimer.unref();
      }
      const results = await Promise.allSettled(searches.map(async ({ minimum, boarding, options, signal: searchSignal }) => {
        const result = await planTransitWithAlternativeFallback(
          this.motis, request, minimum, boarding, options, searchSignal,
        );
        const plan = normalizeMotisPlan(result.payload, {
          request, estimatedFeedTags, transferRules: rules ?? [],
          additionalTransferTimeSeconds: boarding * 60,
        });
        if (result.alternativesOmitted) plan.warnings.push(BUS_ALTERNATIVES_INCOMPLETE_WARNING);
        return plan;
      }));
      for (const [index, result] of results.entries()) {
        if (result.status === 'rejected') {
          warnings.add(searches[index].warning);
          continue;
        }
        const filtered = filterTransferRules(result.value.itineraries.filter(hasTransitLeg), rules);
        candidates.push(...filtered.accepted);
        transferRulesFiltered ||= filtered.removedCount > 0;
        for (const warning of result.value.warnings) warnings.add(warning);
      }
      if (retry && results[0].status === 'rejected' && !candidates.length) return this.unavailable();

      const direct = await walking;
      const directWalks = direct?.itineraries.filter(isDirectWalk) ?? [];
      if (!direct || directWalks.length !== direct.itineraries.length) warnings.add(DIRECT_WALK_UNAVAILABLE_WARNING);
      for (const warning of direct?.warnings ?? []) warnings.add(warning);
      if (transferRulesFiltered) warnings.add(TRANSFER_RULES_WARNING);

      const accepted = mergeDistinctItineraries(candidates, request, rules ?? []);
      const all = [...accepted, ...directWalks];
      const scheduled = selectDepartures(all, request, leavingNow);
      const enriched = this.live ? await this.live.enrich(scheduled, request, signal) : scheduled;
      // A connection can expire during live lookups too. Only redo selection
      // on that boundary, keeping live context for unchanged departures.
      let current = enriched;
      if (leavingNow && enriched.some((item) => !reachable(item, Date.now()))) {
        const liveById = new Map(enriched.map((item) => [item.id, item]));
        current = selectDepartures(all, request, true).map((item) => liveById.get(item.id) ?? item);
      }
      const ranked = rankRoutingItineraries(current, request.preference);
      const itineraries = routingPreferenceUnion(ranked).map((item) => enrichRoutingRailGuidance(item));

      // Atomic rule replacement marks a graph change, even on rollback.
      if (await this.transferRules.load() !== rules) return this.unavailable();

      if (itineraries.length === 0) warnings.add(NO_ROUTES_WARNING);

      return Object.assign(new JourneyPlan(), {
        status: itineraries.length === 0 ? 'NO_ROUTES' : 'OK',
        itineraries,
        warnings: [...warnings],
        generatedAt: new Date().toISOString(),
      }) satisfies RoutingPlan;
    } catch (error) {
      if (signal.aborted) return this.unavailable();
      this.logger.warn(
        error instanceof InvalidMotisResponseError
          ? 'MOTIS retornou uma resposta de viagem inválida.'
          : error instanceof InvalidTransferRulesError
            ? 'As regras configuradas de transferência são inválidas ou estão indisponíveis.'
            : 'A solicitação de planejamento ao MOTIS falhou.',
      );

      return this.unavailable();
    } finally {
      clearTimeout(optionalTimer);
    }
  }

  private unavailable(): JourneyPlan {
    return Object.assign(new JourneyPlan(), {
      status: 'UNAVAILABLE',
      itineraries: [],
      warnings: [UNAVAILABLE_WARNING],
      generatedAt: new Date().toISOString(),
    });
  }

  private estimatedFeedTags(): string[] {
    const value = this.config.get<string>('MOTIS_ESTIMATED_FEED_TAGS');
    return (value ?? transitConfig.estimatedFeedTags.join(','))
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean);
  }
}

function reachable(itinerary: RoutingItinerary, now: number): boolean {
  const departure = latestRoutingDeparture(itinerary);
  return departure === null || departure > now;
}

function selectDepartures(all: RoutingItinerary[], request: RoutingRequest, leavingNow: boolean) {
  const now = Date.now();
  const available = leavingNow ? all.filter((item) => reachable(item, now)) : all;
  // Retain the stale-plan refresh action when every departure has passed.
  return deduplicateRoutingItineraries(available.length ? available : all, request.preference);
}

interface TransitQueryResult {
  payload: unknown;
  alternativesOmitted: boolean;
}

async function planTransitWithAlternativeFallback(
  motis: MotisRoutingClient,
  request: RoutingRequest,
  minimumTransferMinutes: number,
  additionalTransferMinutes: number,
  searchOptions: MotisRoutingSearchOptions,
  signal: AbortSignal,
): Promise<TransitQueryResult> {
  signal.throwIfAborted();
  try {
    return {
      payload: await motis.planTransit(
        request, minimumTransferMinutes, undefined, additionalTransferMinutes, searchOptions, signal,
      ),
      alternativesOmitted: false,
    };
  } catch (error) {
    signal.throwIfAborted();
    if (
      !(error instanceof MotisResponseTooLargeError) ||
      !request.modes.includes('BUS')
    ) {
      throw error;
    }

    return {
      payload: await motis.planTransit(request, minimumTransferMinutes, 0, additionalTransferMinutes, searchOptions, signal),
      alternativesOmitted: true,
    };
  }
}

function hasTransitLeg(itinerary: RoutingItinerary): boolean {
  return itinerary.legs.some((leg) => leg.mode !== 'WALK');
}

function isDirectWalk(itinerary: RoutingItinerary): boolean {
  return itinerary.legs.length > 0 &&
    itinerary.legs.every((leg) => leg.mode === 'WALK');
}

interface TransferFilteredItineraries {
  accepted: RoutingItinerary[];
  removedCount: number;
  retryMinimumSeconds: number;
  retryBoardingMarginSeconds: number;
}

function filterTransferRules(
  itineraries: readonly RoutingItinerary[],
  rules: readonly RoutingTransferRule[] | undefined,
): TransferFilteredItineraries {
  const accepted: RoutingItinerary[] = [];
  let removedCount = 0;
  let retryMinimumSeconds = 0;
  let retryBoardingMarginSeconds = 0;
  for (const itinerary of itineraries) {
    const check = validateMotisRoutingTransfers(
      itinerary,
      rules ?? [],
      DEFAULT_UNKNOWN_TRANSFER_BOARDING_SECONDS,
    );
    if (check.allowed) {
      accepted.push(itinerary);
      continue;
    }

    removedCount += 1;
    if (!check.forbidden) {
      retryMinimumSeconds = Math.max(retryMinimumSeconds, check.retryMinimumSeconds ?? 0);
      retryBoardingMarginSeconds = Math.max(retryBoardingMarginSeconds, check.retryBoardingMarginSeconds ?? 0);
    }
  }
  return { accepted, removedCount, retryMinimumSeconds, retryBoardingMarginSeconds };
}

function mergeDistinctItineraries(
  candidates: readonly RoutingItinerary[],
  request: RoutingRequest,
  rules: readonly RoutingTransferRule[],
): RoutingItinerary[] {
  const unique = new Map<string, RoutingItinerary>();
  const merged = new Set<string>();
  for (const itinerary of candidates) {
    const signature = JSON.stringify([
      routingItineraryPattern(itinerary),
      itinerary.legs.map((leg) => [leg.startTime, leg.endTime, leg.tripId ?? '']),
    ]);
    const existing = unique.get(signature);
    if (!existing) {
      unique.set(signature, itinerary);
      continue;
    }
    merged.add(signature);
    unique.set(signature, mergeBusAlternatives(existing, itinerary));
  }
  for (const key of merged) {
    const itinerary = unique.get(key);
    if (itinerary) pruneIncompatibleAdjacentBusAlternatives(itinerary, request, rules);
  }
  return [...unique.values()];
}

function mergeBusAlternatives(
  first: RoutingItinerary,
  second: RoutingItinerary,
): RoutingItinerary {
  return {
    ...first,
    legs: first.legs.map((leg, index) => {
      const other = second.legs[index];
      if (!leg.busAlternatives && !other?.busAlternatives) return leg;
      const alternatives = new Map<string, NonNullable<typeof leg.busAlternatives>[number]>();
      for (const alternative of [
        ...(leg.busAlternatives ?? []),
        ...(other?.busAlternatives ?? []),
      ]) {
        const key = JSON.stringify([
          alternative.routeId,
          alternative.directionId ?? '',
        ]);
        if (!alternatives.has(key)) alternatives.set(key, alternative);
      }
      return {
        ...leg,
        busAlternatives: [...alternatives.values()],
      };
    }),
  };
}
