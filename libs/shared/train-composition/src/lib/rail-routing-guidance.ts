import type {
  RoutingBoardingSuggestion,
  RoutingItinerary,
  RoutingLeg,
  RoutingPlace,
  RoutingRailGuidance,
} from '@metro/shared/routing-contracts';
import {
  getLineCodeByColorName,
  hardNormalizeString,
  normalizeStationName,
  parseRailLineCode,
} from '@metro/shared/utils';
import type { StaticRailStation } from '@metro/shared/utils';
import { TRAIN_PLATFORM_CONFIGS } from './config/train-platform-configs';
import type {
  TrainLinePlatformConfig,
  TrainPlatformConfig,
  TrainPlatformFeature,
} from './train-composition.models';
import { isValidFeatureForFormation } from './train-composition.helpers';
import { findTrainPlatformConfig } from './train-platform-config';

/**
 * Advice concerns the platform where the passenger will ALIGHT. It is useful
 * when boarding upstream, but never changes route timing or pedestrian paths.
 */
export function enrichRoutingRailGuidance(
  itinerary: RoutingItinerary,
  configs: readonly TrainLinePlatformConfig[] = TRAIN_PLATFORM_CONFIGS,
): RoutingItinerary {
  return {
    ...itinerary,
    legs: itinerary.legs.map((leg, index) => {
      if (leg.mode !== 'RAIL') return leg;
      const nextTransit = itinerary.legs.slice(index + 1)
        .find((candidate) => candidate.mode !== 'WALK');
      // A through service does not require the passenger to leave the train.
      if (nextTransit?.interlineWithPreviousLeg) return leg;
      const guidance = getRailRoutingGuidance(leg, nextTransit, configs);
      return guidance ? { ...leg, railGuidance: guidance } : leg;
    }),
  };
}

export function getRailRoutingGuidance(
  leg: RoutingLeg,
  nextTransit?: RoutingLeg,
  configs: readonly TrainLinePlatformConfig[] = TRAIN_PLATFORM_CONFIGS,
): RoutingRailGuidance | undefined {
  if (leg.mode !== 'RAIL') return undefined;
  const line = resolveLine(leg, configs);
  if (!line) return undefined;
  const alighting = resolveStation(line, leg.to);
  const boarding = resolveStation(line, leg.from);
  if (!alighting || !boarding || alighting.code === boarding.code) {
    return undefined;
  }
  const platform = resolveArrivalPlatform(line, boarding, alighting, leg, configs);
  if (!platform) return undefined;

  const nextLine = nextTransit?.mode === 'RAIL'
    ? resolveLine(nextTransit, configs)
    : undefined;
  const nextStation = nextLine && nextTransit
    ? resolveStation(nextLine, nextTransit.from)
    : undefined;
  const transfer = nextTransit?.mode === 'RAIL';
  const candidates = platform.features
    .filter((feature) => isValidFeatureForFormation(feature, platform.formation))
    .map((feature) => ({
      feature,
      score: getFeatureScore(feature, transfer, nextLine?.lineCode, nextStation?.code),
    }))
    .filter((candidate) => candidate.score > 0)
    .sort((left, right) => right.score - left.score);
  const suggestions = candidates.slice(0, 3)
    .map(({ feature }) => toSuggestion(feature, platform, transfer));
  if (!suggestions.length) return undefined;

  const hasOnlyAccessHints = suggestions.every(
    (suggestion) => suggestion.purpose === 'PLATFORM_ACCESS',
  );
  return {
    lineCode: line.lineCode,
    stationCode: alighting.code,
    stationName: alighting.name,
    directionName: leg.headsign || leg.tripTo?.label || '',
    ...(platform.directionalFactReview?.status !== 'unknown' && platform.disembarkingSide
      ? { disembarkingSide: platform.disembarkingSide }
      : {}),
    suggestions,
    notice: hasOnlyAccessHints
      ? 'Acesso à plataforma mapeado. A ligação com a saída ou transferência não foi confirmada; siga a sinalização.'
      : 'Posições contadas a partir da frente do trem no sentido de viagem. Confirme a sinalização; não há ganho de tempo medido.',
  };
}

function resolveLine(
  leg: RoutingLeg,
  configs: readonly TrainLinePlatformConfig[],
): TrainLinePlatformConfig | undefined {
  const candidates = new Set<string>();
  for (const value of [leg.routeShortName, leg.routeLongName]) {
    if (!value) continue;
    const code = parseRailLineCode(value) ?? getLineCodeByColorName(value) ??
      (/^\d{1,2}$/.test(value.trim()) ? Number(value.trim()) : undefined);
    if (code !== undefined) candidates.add(`L${code}`);
  }
  const routeCode = leg.routeId?.match(/(?:^|[:_])L(\d{1,2})(?:$|[:_])/i)?.[1];
  if (routeCode) candidates.add(`L${Number(routeCode)}`);
  if (candidates.size !== 1) return undefined;
  return configs.find((line) => candidates.has(line.lineCode));
}

function stationKey(value: string): string {
  return hardNormalizeString(normalizeStationName(value));
}

function resolveStation(
  line: TrainLinePlatformConfig,
  place: RoutingPlace,
): StaticRailStation | undefined {
  const explicitLine = place.stopId?.match(/(?:^|[:_])L(\d{1,2}):/)?.[1];
  if (explicitLine && `L${Number(explicitLine)}` !== line.lineCode) return undefined;
  const idParts = place.stopId?.split(':');
  const code = place.stopCode ?? idParts?.[idParts.length - 1];
  const byCode = line.stations.find((station) => station.code === code);
  if (byCode) return byCode;
  const matches = line.stations.filter((station) =>
    [station.name, ...(station.alternativeNames ?? [])]
      .some((name) => stationKey(name) === stationKey(place.label)),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

function resolveArrivalPlatform(
  line: TrainLinePlatformConfig,
  boarding: StaticRailStation,
  alighting: StaticRailStation,
  leg: RoutingLeg,
  configs: readonly TrainLinePlatformConfig[],
): TrainPlatformConfig | undefined {
  const destination = leg.tripTo ? resolveStation(line, leg.tripTo) : undefined;
  const headsign = leg.headsign
    ? resolveStation(line, { ...leg.to, stopId: undefined, stopCode: undefined, label: leg.headsign })
    : undefined;
  if (destination && headsign && destination.code !== headsign.code) return undefined;
  const terminus = destination ?? headsign;
  if (terminus) {
    return findTrainPlatformConfig(configs, line.lineCode, alighting.code,
      terminus.code, terminus.name);
  }

  // Direction can also be established by a monotone sequence of known stops.
  // Never use an arbitrary first platform when direction evidence is missing.
  const codes = [boarding, ...leg.intermediateStops.map((stop) => resolveStation(line, stop)), alighting];
  const knownStations = codes.filter((station): station is StaticRailStation => Boolean(station));
  if (knownStations.length !== codes.length) return undefined;
  const indices = knownStations.map((station) => line.stations.indexOf(station));
  const sign = Math.sign(indices[indices.length - 1] - indices[0]);
  if (!sign || indices.some((index, i) => i > 0 && Math.sign(index - indices[i - 1]) !== sign)) {
    return undefined;
  }
  const matching = (line.platforms[alighting.code] ?? []).filter((platform) =>
    platform.direction.destinationCodes?.some((code) => {
      const index = line.stations.findIndex((station) => station.code === code);
      return index >= 0 && Math.sign(index - indices[0]) === sign;
    }),
  );
  if (matching.length !== 1) return undefined;
  const terminalCode = matching[0].direction.destinationCodes?.[0];
  return terminalCode
    ? findTrainPlatformConfig(configs, line.lineCode, alighting.code, terminalCode, '')
    : undefined;
}

function getFeatureScore(
  feature: TrainPlatformFeature,
  transfer: boolean,
  nextLineCode?: string,
  nextStationCode?: string,
): number {
  const lineTargets = feature.routing?.targetLineCodes ??
    (feature.targetLine ? [feature.targetLine.code] : []);
  const stationTargets = feature.routing?.targetStationCodes ?? [];
  if (lineTargets.length && (!transfer || !nextLineCode || !lineTargets.includes(nextLineCode))) return 0;
  if (stationTargets.length && (!nextStationCode || !stationTargets.includes(nextStationCode))) return 0;
  const purpose = getPurpose(feature, transfer);
  if (transfer && purpose === 'TRANSFER') return lineTargets.length ? 5 : 3;
  if (!transfer && purpose === 'EXIT') return 4;
  if (purpose === 'PLATFORM_ACCESS') return 1;
  return 0;
}

function getPurpose(
  feature: TrainPlatformFeature,
  transfer: boolean,
): RoutingBoardingSuggestion['purpose'] | undefined {
  if (feature.routing) {
    if (transfer && feature.routing.purposes.includes('transfer')) return 'TRANSFER';
    if (!transfer && feature.routing.purposes.includes('exit')) return 'EXIT';
    return feature.routing.purposes.includes('platform-access') ? 'PLATFORM_ACCESS' : undefined;
  }
  switch (feature.type) {
    case 'exit': return 'EXIT';
    case 'transfer': return 'TRANSFER';
    case 'stairs':
    case 'escalator-up':
    case 'escalator-down':
    case 'escalator-both':
    case 'elevator': return 'PLATFORM_ACCESS';
    default: return undefined;
  }
}

function toSuggestion(
  feature: TrainPlatformFeature,
  platform: TrainPlatformConfig,
  transfer: boolean,
): RoutingBoardingSuggestion {
  const anchor = feature.anchor;
  let carPositions: number[];
  let doorPositions: number[] = [];
  let positionLabel: string;
  switch (anchor.type) {
    case 'before-first-car':
      carPositions = [1];
      positionLabel = 'Antes do primeiro carro';
      break;
    case 'after-last-car':
      carPositions = [platform.formation.carCount];
      positionLabel = 'Após o último carro';
      break;
    case 'between-cars':
      carPositions = [anchor.afterCarPosition, anchor.afterCarPosition + 1];
      positionLabel = `Entre os carros ${carPositions[0]} e ${carPositions[1]}`;
      break;
    case 'between-doors':
      carPositions = [anchor.carPosition];
      doorPositions = [anchor.fromDoorPosition, anchor.toDoorPosition];
      positionLabel = `Carro ${anchor.carPosition}, entre as portas ${anchor.fromDoorPosition} e ${anchor.toDoorPosition}`;
      break;
    case 'door':
      carPositions = [anchor.carPosition];
      doorPositions = [anchor.doorPosition];
      positionLabel = `Carro ${anchor.carPosition}, porta ${anchor.doorPosition}`;
      break;
    case 'car':
      carPositions = [anchor.carPosition];
      positionLabel = `Carro ${anchor.carPosition}`;
      break;
  }
  return {
    featureId: feature.id,
    featureType: feature.type,
    label: feature.label,
    purpose: getPurpose(feature, transfer) ?? (transfer ? 'TRANSFER' : 'EXIT'),
    carPositions,
    doorPositions,
    positionLabel,
    targetLineCode: feature.targetLine?.code ?? feature.routing?.targetLineCodes?.[0],
  };
}
