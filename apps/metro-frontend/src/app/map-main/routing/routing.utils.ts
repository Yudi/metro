import type {
  RoutingGeometry,
  RoutingItinerary,
  RoutingLeg,
  RoutingPreference,
  RoutingStep,
} from '@metro/shared/routing-contracts';

const SAO_PAULO_TIME_ZONE = 'America/Sao_Paulo';

export const ROUTING_PREFERENCES: readonly {
  value: RoutingPreference;
  label: string;
}[] = [
  { value: 'EARLIEST_ARRIVAL', label: 'Recomendadas' },
  { value: 'FEWER_TRANSFERS', label: 'Menos baldeações' },
  { value: 'LESS_WALKING', label: 'Menos caminhada' },
];

export function decodeRoutingGeometry(
  geometry: RoutingGeometry | undefined,
): [number, number][] {
  if (
    !geometry?.points ||
    !Number.isInteger(geometry.precision) ||
    geometry.precision < 0 ||
    geometry.precision > 7
  ) {
    return [];
  }

  const scale = 10 ** geometry.precision;
  const coordinates: [number, number][] = [];
  let index = 0;
  let latitude = 0;
  let longitude = 0;

  const readDelta = (): number | null => {
    let result = 0;
    let shift = 0;

    while (index < geometry.points.length && shift <= 30) {
      const value = geometry.points.charCodeAt(index++) - 63;
      if (value < 0 || value > 63) return null;
      result |= (value & 0x1f) << shift;
      shift += 5;
      if (value < 0x20) {
        return (result & 1) === 1 ? ~(result >> 1) : result >> 1;
      }
    }

    return null;
  };

  while (index < geometry.points.length) {
    const latitudeDelta = readDelta();
    const longitudeDelta = readDelta();
    if (latitudeDelta === null || longitudeDelta === null) return [];

    latitude += latitudeDelta;
    longitude += longitudeDelta;
    const latitudeDegrees = latitude / scale;
    const longitudeDegrees = longitude / scale;
    if (
      !Number.isFinite(latitudeDegrees) ||
      !Number.isFinite(longitudeDegrees) ||
      Math.abs(latitudeDegrees) > 90 ||
      Math.abs(longitudeDegrees) > 180
    ) {
      return [];
    }
    coordinates.push([longitudeDegrees, latitudeDegrees]);
  }

  return coordinates.length > 1 ? coordinates : [];
}

export function getItineraryCoordinates(
  itinerary: RoutingItinerary,
): [number, number][] {
  const coordinates: [number, number][] = [];
  const first = itinerary.legs[0];
  const last = itinerary.legs[itinerary.legs.length - 1];
  if (first) coordinates.push([first.from.longitude, first.from.latitude]);

  for (const leg of itinerary.legs) {
    coordinates.push(...decodeRoutingGeometry(leg.geometry));
  }

  if (last) coordinates.push([last.to.longitude, last.to.latitude]);
  return coordinates.filter(([longitude, latitude]) =>
    Number.isFinite(longitude) &&
    Number.isFinite(latitude) &&
    Math.abs(longitude) <= 180 &&
    Math.abs(latitude) <= 90,
  );
}

export function formatRoutingDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return 'Duração indisponível';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes === 0
    ? `${hours} h`
    : `${hours} h ${remainingMinutes} min`;
}

export function formatRoutingDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return 'Distância indisponível';
  return meters < 1000
    ? `${Math.round(meters)} m`
    : `${(meters / 1000).toLocaleString('pt-BR', {
        maximumFractionDigits: 1,
      })} km`;
}

function normalizeRoutingDirection(direction: string): string {
  return direction
    .trim()
    .toLocaleUpperCase('en-US')
    .replace(/[\s-]+/g, '_');
}

function normalizeRoutingStreetName(streetName: string): string {
  return streetName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLocaleLowerCase('pt-BR');
}

export function hasRoutingStepLevelChange(step: RoutingStep): boolean {
  return (
    step.fromLevel !== undefined &&
    step.toLevel !== undefined &&
    step.fromLevel !== step.toLevel
  );
}

/** Groups adjacent straight-ahead fragments without changing the route contract. */
export function groupConsecutiveRoutingSteps(
  steps: readonly RoutingStep[],
): RoutingStep[] {
  const grouped: RoutingStep[] = [];

  for (const step of steps) {
    const isPlainContinue =
      normalizeRoutingDirection(step.relativeDirection) === 'CONTINUE' &&
      !hasRoutingStepLevelChange(step);
    const previous = grouped[grouped.length - 1];
    const previousIsPlainContinue = previous
      ? normalizeRoutingDirection(previous.relativeDirection) === 'CONTINUE' &&
        !hasRoutingStepLevelChange(previous)
      : false;

    if (
      isPlainContinue &&
      previous &&
      previousIsPlainContinue &&
      (previous.toLevel === undefined || step.fromLevel === undefined ||
        previous.toLevel === step.fromLevel) &&
      normalizeRoutingStreetName(previous.streetName) ===
        normalizeRoutingStreetName(step.streetName)
    ) {
      grouped[grouped.length - 1] = {
        ...previous,
        distance: previous.distance + step.distance,
      };
      continue;
    }

    grouped.push(step);
  }

  return grouped;
}

export function formatSaoPauloTime(value: string | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: SAO_PAULO_TIME_ZONE,
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/** Mark later service days relative to the requested São Paulo date. */
export function formatSaoPauloJourneyTime(
  value: string | undefined,
  reference?: string | null,
): string {
  const time = formatSaoPauloTime(value);
  if (!value || !reference) return time;
  const date = new Date(value);
  const referenceDate = new Date(reference);
  if (Number.isNaN(date.getTime()) || Number.isNaN(referenceDate.getTime())) return time;
  const day = formatSaoPauloDateTimeInput(date).slice(0, 10);
  const referenceDay = formatSaoPauloDateTimeInput(referenceDate).slice(0, 10);
  const daysLater = (Date.parse(`${day}T00:00:00Z`) - Date.parse(`${referenceDay}T00:00:00Z`)) / 86_400_000;
  return daysLater > 0 ? `${time} (+${daysLater})` : time;
}

export function formatSaoPauloDateTimeInput(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: SAO_PAULO_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return `${value('year')}-${value('month')}-${value('day')}T${value('hour')}:${value('minute')}`;
}

export function formatSaoPauloDateTime(value: string | undefined): string {
  if (!value) return 'Agora';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Horário inválido';
  return new Intl.DateTimeFormat('pt-BR', {
    timeZone: SAO_PAULO_TIME_ZONE,
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/** Converts the map's São Paulo wall-clock input into a UTC ISO instant. */
export function saoPauloDateTimeToIso(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return null;

  const [, yearValue, monthValue, dayValue, hourValue, minuteValue] = match;
  const target = {
    year: Number(yearValue),
    month: Number(monthValue),
    day: Number(dayValue),
    hour: Number(hourValue),
    minute: Number(minuteValue),
  };
  const targetAsUtc = Date.UTC(
    target.year,
    target.month - 1,
    target.day,
    target.hour,
    target.minute,
  );
  const calendarDate = new Date(targetAsUtc);
  if (
    calendarDate.getUTCFullYear() !== target.year ||
    calendarDate.getUTCMonth() !== target.month - 1 ||
    calendarDate.getUTCDate() !== target.day ||
    target.hour > 23 ||
    target.minute > 59
  ) {
    return null;
  }

  let candidate = targetAsUtc;
  for (let attempt = 0; attempt < 3; attempt++) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: SAO_PAULO_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(new Date(candidate));
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      Number(parts.find((item) => item.type === type)?.value);
    const renderedAsUtc = Date.UTC(
      part('year'),
      part('month') - 1,
      part('day'),
      part('hour'),
      part('minute'),
    );
    const difference = targetAsUtc - renderedAsUtc;
    if (difference === 0) return new Date(candidate).toISOString();
    candidate += difference;
  }

  return null;
}

export function formatRoutingStep(step: RoutingStep): string {
  const direction = normalizeRoutingDirection(step.relativeDirection);
  const labels: Record<string, string> = {
    CONTINUE: 'Continue',
    DEPART: 'Comece',
    LEFT: 'Vire à esquerda',
    RIGHT: 'Vire à direita',
    SLIGHTLY_LEFT: 'Vire levemente à esquerda',
    SLIGHTLY_RIGHT: 'Vire levemente à direita',
    HARD_LEFT: 'Vire acentuadamente à esquerda',
    HARD_RIGHT: 'Vire acentuadamente à direita',
    CIRCLE_CLOCKWISE: 'Siga pela rotatória',
    CIRCLE_COUNTERCLOCKWISE: 'Siga pela rotatória',
    ENTER_STATION: 'Entre na estação',
    EXIT_STATION: 'Saia da estação',
    ELEVATOR: 'Use o elevador',
    STAIRS: 'Use a escada',
    ESCALATOR: 'Use a escada rolante',
  };
  const instruction = labels[direction] ?? 'Continue';
  const street = step.streetName.trim();
  return street ? `${instruction} por ${street}` : instruction;
}

export function getWalkKindLabel(leg: RoutingLeg): string {
  switch (leg.walkKind) {
    case 'ACCESS':
      return 'Caminhada até o transporte';
    case 'TRANSFER':
      return 'Baldeação a pé';
    case 'EGRESS':
      return 'Caminhada até o destino';
    case 'DIRECT':
      return 'Trecho a pé';
    default:
      return 'Caminhada';
  }
}

export function getRoutingLegModeLabel(leg: RoutingLeg): string {
  if (leg.mode === 'WALK') return getWalkKindLabel(leg);
  if (leg.mode === 'BUS') {
    return leg.routeShortName
      ? `Ônibus ${leg.routeShortName}`
      : 'Ônibus';
  }
  return leg.routeShortName
    ? `Trem ${leg.routeShortName}`
    : 'Trem ou metrô';
}

export function getRoutingDataLabel(leg: RoutingLeg): string {
  if (leg.mode === 'WALK') return 'Tempo estimado';
  if (leg.estimatedTimetable) return 'Horários estimados';
  if (leg.realTime) return 'Tempo real';
  return 'Horário publicado';
}

export function getRailSuggestionLabel(
  positions: readonly number[],
  noun: 'carro' | 'porta',
): string {
  if (positions.length === 0) return '';
  const values = positions.join(', ').replace(/, ([^,]*)$/, ' e $1');
  const label = noun === 'carro' ? 'Carro' : 'Porta';
  return `${label}${positions.length === 1 ? '' : 's'} ${values}`;
}
