import { transitConfig } from '../cities/transit-city';
import { localTime } from '@metro/shared/cities/clock';
import { Injectable } from '@nestjs/common';
import {
  RailRealtimeSourcePort,
  RailStatusSourcePort,
  type RailStatusSourceLine,
} from '@metro/rail-integration-contracts';
import { selectDistinctRoutingItineraries } from '@metro/shared/routing-contracts';
import type {
  RoutingItinerary,
  RoutingLeg,
  RoutingLiveInfo,
  RoutingRequest,
} from '@metro/shared/routing-contracts';
import {
  hasNextTrainIntegration,
  isValidNextTrainStation,
  getStaticRailStationsByLine,
  type ExtendedNextTrainLineCode,
} from '@metro/shared/utils';
import { OlhoVivoApiService } from '../realtime/services/olhovivo-api.service';
import { RouteStopMappingService } from '../realtime/services/route-stop-mapping.service';

const SNAPSHOT_TTL_MS = 30_000;
const LIVE_HORIZON_MS = 30 * 60_000;
const LIVE_BUDGET_MS = 2_000;
const MAX_SNAPSHOT_KEYS = 64;
const MAX_INFLIGHT = 12;
const MAX_PLAN_LEGS = 12;
const CONTEXT_NOTICE =
  'Próxima previsão disponível após o tempo necessário para chegar ao ponto, neste sentido. Não identifica a viagem programada nem altera os horários da rota.';

interface RailArrivalContext {
  time: string;
  checkedAt: string;
  directionOnly: boolean;
}

interface RailStopIdentity {
  line: string;
  station: string;
}

/** Adds live service context without assigning an unrelated vehicle to a GTFS trip. */
@Injectable()
export class RoutingLiveService {
  private readonly snapshots = new Map<
    string,
    { expiresAt: number; value: Promise<unknown> }
  >();
  private inflight = 0;

  constructor(
    private readonly rail: RailRealtimeSourcePort,
    private readonly status: RailStatusSourcePort,
    private readonly bus: OlhoVivoApiService,
    private readonly mapping: RouteStopMappingService,
  ) {}

  async enrich(
    itineraries: RoutingItinerary[],
    request: RoutingRequest,
    signal: AbortSignal,
  ): Promise<RoutingItinerary[]> {
    const now = Date.now();
    const departure = Date.parse(request.departureTime ?? new Date(now).toISOString());
    if (
      signal.aborted || departure < now - 5 * 60_000 ||
      departure > now + LIVE_HORIZON_MS
    ) return itineraries;
    const visible = new Set(selectDistinctRoutingItineraries(itineraries, request.preference));
    const prioritized = [...visible, ...itineraries.filter((item) => !visible.has(item))];
    const legs = [...new Map(prioritized.flatMap((itinerary) => itinerary.legs)
      .filter((leg) => leg.mode !== 'WALK' && Date.parse(leg.startTime) >= now - 60_000 && Date.parse(leg.startTime) <= now + LIVE_HORIZON_MS)
      .map((leg) => [leg.id, leg])).values()];
    const readyAt = new Map<string, number>();
    for (const itinerary of itineraries) {
      let reachableAt = Math.max(now, departure);
      let hasBoardedTransit = false;
      for (const leg of itinerary.legs) {
        if (leg.mode === 'WALK') {
          // Initial access can start at the requested departure: the engine's
          // just-in-time walk schedule is not evidence of a timed access gate.
          // Later walks retain the validated previous arrival/transfer timeline.
          const walkStart = hasBoardedTransit
            ? Math.max(reachableAt, Date.parse(leg.startTime))
            : reachableAt;
          reachableAt = walkStart + leg.duration * 1_000;
          continue;
        }
        readyAt.set(leg.id, Math.max(readyAt.get(leg.id) ?? now, reachableAt));
        hasBoardedTransit = true;
        // A different live vehicle cannot establish the downstream arrival of
        // this scheduled trip. Stop predicting later connections if it is missed.
        reachableAt = reachableAt <= Date.parse(leg.startTime)
          ? Date.parse(leg.endTime)
          : Number.POSITIVE_INFINITY;
      }
    }
    const context = new Map<string, RoutingLiveInfo>();
    let accepting = true;
    const work = Promise.all(legs.map(async (leg, index) => {
      try {
        const allowPrediction = index < MAX_PLAN_LEGS;
        if (!allowPrediction && leg.mode !== 'RAIL') return;
        const boardingReadyAt = readyAt.get(leg.id) ?? now;
        const publish = (info: RoutingLiveInfo) => {
          if (accepting && !signal.aborted) context.set(leg.id, info);
        };
        if (leg.mode === 'RAIL') {
          await this.railInfo(leg, boardingReadyAt, allowPrediction, publish);
        } else {
          const info = await this.busInfo(leg, boardingReadyAt);
          if (info) publish(info);
        }
      } catch {
        // A missing live source does not invalidate the scheduled journey.
      }
    }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort: (() => void) | undefined;
    const budget = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, LIVE_BUDGET_MS);
      onAbort = resolve;
      signal.addEventListener('abort', onAbort, { once: true });
    });
    await Promise.race([work, budget]);
    accepting = false;
    clearTimeout(timer);
    if (onAbort) signal.removeEventListener('abort', onAbort);
    return itineraries.map((itinerary) => ({
      ...itinerary,
      legs: itinerary.legs.map((leg) => context.has(leg.id) ? { ...leg, liveInfo: context.get(leg.id) } : leg),
    }));
  }

  private async railInfo(
    leg: RoutingLeg,
    readyAt: number,
    allowPrediction: boolean,
    publish: (info: RoutingLiveInfo) => void,
  ): Promise<void> {
    const from = railStop(leg.from.stopId);
    if (!from || leg.routeShortName !== from.line) return;
    let status: { line: RailStatusSourceLine; checkedAt: number } | undefined;
    let arrival: RailArrivalContext | undefined;
    const publishAvailableContext = () => {
      const current = status?.line;
      const disrupted = current && !['OperacaoNormal', 'DadosIndisponiveis'].includes(current.statusCode);
      if (!disrupted && !arrival) return;
      publish({
        checkedAt: arrival?.checkedAt ?? new Date(status?.checkedAt ?? Date.now()).toISOString(),
        ...(disrupted ? { status: current.statusCode } : {}),
        ...(arrival ? { nextArrivalTime: arrival.time } : {}),
        notice: [
          disrupted ? `${from.line}: ${current.statusLabel}. ${current.description ?? ''} O funcionamento pode mudar até o embarque.` : '',
          arrival ? CONTEXT_NOTICE : 'Status consultado agora; os horários da rota continuam programados.',
          arrival?.directionOnly ? 'Previsão apenas para o sentido da rota. O destino final do veículo não foi confirmado; confira o destino do trem antes de embarcar.' : '',
        ].filter(Boolean).join(' '),
      });
    };
    // Publish each optional source independently: a slow status must not hide a
    // ready prediction, nor a slow prediction hide an already reported disruption.
    await Promise.allSettled([
      this.snapshot('rail-status', () => this.status.fetchRailStatusLines()).then((snapshot) => {
        const line = snapshot.data.get(Number(from.line.slice(1)));
        if (line) status = { line, checkedAt: snapshot.checkedAt };
        publishAvailableContext();
      }),
      (allowPrediction ? this.railArrival(leg, from, readyAt) : Promise.resolve(undefined)).then((prediction) => {
        arrival = prediction;
        publishAvailableContext();
      }),
    ]);
  }

  private async railArrival(
    leg: RoutingLeg,
    from: RailStopIdentity,
    readyAt: number,
  ): Promise<RailArrivalContext | undefined> {
    const destination = railStop(leg.tripTo?.stopId);
    if (!destination || destination.line !== from.line || !hasNextTrainIntegration(from.line)) return undefined;
    const line = from.line as ExtendedNextTrainLineCode;
    if (!isValidNextTrainStation(line, from.station)) return undefined;
    const snapshot = await this.snapshot(`rail:${line}:${from.station}`, () => this.rail.fetchNextTrains(line, from.station));
    if (!snapshot.data.success || snapshot.data.isApiError) return undefined;
    const alighting = railStop(leg.to.stopId);
    const stations = getStaticRailStationsByLine(line) ?? [];
    const stationIndex = (code: string) => stations.findIndex((station) => station.code === code);
    const boardingIndex = stationIndex(from.station);
    const alightingIndex = alighting?.line === line ? stationIndex(alighting.station) : -1;
    const terminalIndex = stationIndex(destination.station);
    const intendedDirection = Math.sign(alightingIndex - boardingIndex);
    const arrivals = snapshot.data.trains.flatMap((train) => {
      const directionOnly = Boolean(train.directionReferenceCode);
      if (directionOnly) {
        const referenceIndex = stationIndex(train.directionReferenceCode ?? '');
        if (
          boardingIndex < 0 || alightingIndex < 0 || terminalIndex < 0 ||
          intendedDirection === 0 || referenceIndex < 0 ||
          referenceIndex - boardingIndex !== intendedDirection ||
          Math.sign(terminalIndex - boardingIndex) !== intendedDirection
        ) return [];
      } else if (train.destinationCode !== destination.station) {
        // A known shorter service is not evidence it reaches the requested stop.
        return [];
      }
      const time = predictionInstant(train.arrivalTime, snapshot.checkedAt);
      return time !== undefined && time >= readyAt ? [{ time, directionOnly }] : [];
    }).sort((left, right) => left.time - right.time);
    const first = arrivals[0];
    if (!first) return undefined;
    return {
      time: new Date(first.time).toISOString(),
      checkedAt: new Date(snapshot.checkedAt).toISOString(),
      directionOnly: first.directionOnly,
    };
  }

  private async busInfo(leg: RoutingLeg, readyAt: number): Promise<RoutingLiveInfo | undefined> {
    // Feed qualification and a verified stop mapping prevent cross-network ID collisions.
    const stop = leg.from.stopId?.match(/^sptrans_(\d+)$/)?.[1];
    if (!leg.routeId?.startsWith('sptrans_') || !stop || !leg.headsign || !leg.routeShortName) return undefined;
    const snapshot = await this.snapshot(`bus:${stop}`, async () => {
      const code = await this.mapping.getApiStopCode(stop);
      return code === null ? undefined : { code, response: await this.bus.getStopArrivals(code) };
    });
    const data = snapshot.data?.response;
    if (!data?.p || data.p.cp !== snapshot.data?.code) return undefined;
    const reference = predictionInstant(data.hr, snapshot.checkedAt, 2 * 60_000, 2 * 60_000);
    if (reference === undefined || Math.abs(reference - snapshot.checkedAt) > 2 * 60_000) return undefined;
    const lines = data.p.l.filter((line) => line.c === leg.routeShortName &&
      (line.sl === 1 || line.sl === 2) &&
      normalized(line.sl === 1 ? line.lt0 : line.lt1) === normalized(leg.headsign ?? ''));
    if (lines.length !== 1) return undefined;
    const arrivals = lines[0].vs.filter((vehicle) => {
      const recordedAt = Date.parse(vehicle.ta);
      return recordedAt <= snapshot.checkedAt + 5_000 && recordedAt >= snapshot.checkedAt - 90_000;
    }).map((vehicle) => predictionInstant(vehicle.t, snapshot.checkedAt))
      .filter((time): time is number => time !== undefined && time >= readyAt);
    if (!arrivals.length) return undefined;
    return { checkedAt: new Date(snapshot.checkedAt).toISOString(), nextArrivalTime: new Date(Math.min(...arrivals)).toISOString(), notice: CONTEXT_NOTICE };
  }

  private snapshot<T>(key: string, load: () => Promise<T>): Promise<{ data: T; checkedAt: number }> {
    const now = Date.now();
    for (const [cachedKey, entry] of this.snapshots) {
      if (entry.expiresAt <= now) this.snapshots.delete(cachedKey);
    }
    const cached = this.snapshots.get(key);
    if (cached) return cached.value as Promise<{ data: T; checkedAt: number }>;
    if (this.inflight >= MAX_INFLIGHT || this.snapshots.size >= MAX_SNAPSHOT_KEYS) return Promise.reject(new Error('Live context capacity reached'));
    this.inflight += 1;
    // Expire from request start, so a slow response is never considered fresh.
    const value = Promise.resolve().then(load).then((data) => ({ data, checkedAt: now })).finally(() => { this.inflight -= 1; });
    this.snapshots.set(key, { expiresAt: now + SNAPSHOT_TTL_MS, value });
    return value;
  }
}

function railStop(id: string | undefined): RailStopIdentity | undefined {
  const match = id?.match(/^preferred_rail:(L\d{1,2}):([A-Z0-9]+)$/);
  return match ? { line: match[1], station: match[2] } : undefined;
}

function normalized(value: string): string {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toUpperCase();
}

/** Resolve a local source clock to the nearest service date, including midnight. */
export function predictionInstant(
  value: string | undefined,
  checkedAt: number,
  horizon = LIVE_HORIZON_MS,
  pastTolerance = 60_000,
  timeZone = transitConfig.city.timeZone,
): number | undefined {
  if (!value || !/^\d{2}:\d{2}(?::\d{2})?$/.test(value)) return undefined;
  const [hour, minute, second = 0] = value.split(':').map(Number);
  if (hour > 23 || minute > 59 || second > 59) return undefined;
  if (!Number.isFinite(checkedAt)) return undefined;
  const localDate = localTime(checkedAt, timeZone).toPlainDate();
  const candidates = [-1, 0, 1]
    .map((days) => localDate.add({ days }).toZonedDateTime({
      timeZone,
      plainTime: { hour, minute, second },
    }))
    .filter((candidate) => candidate.hour === hour && candidate.minute === minute)
    .map((candidate) => candidate.epochMilliseconds)
    .filter((time) => time >= checkedAt - pastTolerance && time <= checkedAt + horizon);
  return candidates.length === 1 ? candidates[0] : undefined;
}
