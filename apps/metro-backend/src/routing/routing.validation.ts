import { BadRequestException } from '@nestjs/common';
import type {
  RoutingLocation,
  RoutingPreference,
  RoutingRequest,
  RoutingTransitMode,
} from '@metro/shared/routing-contracts';
import {
  JourneyPreference,
  JourneyTransitMode,
  type JourneyPlanInput,
} from './routing.graphql';

const MAX_LABEL_LENGTH = 120;
const MAX_FUTURE_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_PAST_MS = 60 * 1000;
const DATETIME_WITH_OFFSET =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|([+-])(\d{2}):(\d{2}))$/;

export function validateJourneyPlanInput(
  input: JourneyPlanInput,
  now = Date.now(),
): RoutingRequest {
  if (!input || typeof input !== 'object') {
    throw new BadRequestException('Informe os dados da viagem.');
  }

  const origin = validateLocation(input.origin, 'origin');
  const destination = validateLocation(input.destination, 'destination');
  const modes = validateModes(input.modes);
  const departureTime = validateDepartureTime(input.departureTime, now);
  const preference = validatePreference(input.preference);

  return {
    origin,
    destination,
    departureTime: departureTime ?? new Date(now).toISOString(),
    modes,
    preference,
  };
}

function validateLocation(
  value: RoutingLocation | undefined,
  name: 'origin' | 'destination',
): RoutingLocation {
  if (!value || typeof value !== 'object') {
    throw new BadRequestException(
      `Informe a localização de ${name === 'origin' ? 'origem' : 'destino'}.`,
    );
  }

  const { latitude, longitude } = value;
  if (
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90 ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180
  ) {
    throw new BadRequestException(
      `As coordenadas de ${name === 'origin' ? 'origem' : 'destino'} estão fora do intervalo válido.`,
    );
  }

  if (typeof value.label !== 'string') {
    throw new BadRequestException(
      `Informe o nome de ${name === 'origin' ? 'origem' : 'destino'}.`,
    );
  }
  const label = value.label.trim();
  if (
    label.length === 0 ||
    label.length > MAX_LABEL_LENGTH ||
    hasControlCharacters(label)
  ) {
    throw new BadRequestException(
      `O nome de ${name === 'origin' ? 'origem' : 'destino'} deve ter de 1 a ${MAX_LABEL_LENGTH} caracteres válidos.`,
    );
  }

  return { latitude, longitude, label };
}

function validateModes(values: unknown): RoutingTransitMode[] {
  if (!Array.isArray(values) || values.length === 0 || values.length > 2) {
    throw new BadRequestException(
      'Selecione ao menos um meio de transporte e no máximo dois.',
    );
  }

  const unique = new Set<string>();
  for (const value of values) {
    if (
      value !== JourneyTransitMode.BUS &&
      value !== JourneyTransitMode.RAIL
    ) {
      throw new BadRequestException('Um dos meios de transporte não é permitido.');
    }
    unique.add(value);
  }

  return [...unique] as RoutingTransitMode[];
}

function validatePreference(value: unknown): RoutingPreference {
  if (value === undefined || value === null) {
    return JourneyPreference.EARLIEST_ARRIVAL;
  }

  if (
    value !== JourneyPreference.EARLIEST_ARRIVAL &&
    value !== JourneyPreference.FEWER_TRANSFERS &&
    value !== JourneyPreference.LESS_WALKING
  ) {
    throw new BadRequestException('A preferência de viagem não é válida.');
  }

  return value;
}

function validateDepartureTime(
  value: unknown,
  now: number,
): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !isDateTimeWithOffset(value)) {
    throw new BadRequestException(
      'O horário de partida deve estar no formato ISO e incluir o fuso horário.',
    );
  }

  const timestamp = Date.parse(value);
  if (
    !Number.isFinite(timestamp) ||
    timestamp < now - MAX_PAST_MS ||
    timestamp > now + MAX_FUTURE_MS
  ) {
    throw new BadRequestException(
      'O horário de partida deve estar entre agora e os próximos 30 dias.',
    );
  }

  return value;
}

function isDateTimeWithOffset(value: string): boolean {
  const match = DATETIME_WITH_OFFSET.exec(value);
  if (!match) return false;

  const [, yearText, monthText, dayText, hourText, minuteText, secondText] =
    match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  const second = Number(secondText ?? '0');

  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth(year, month) ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return false;
  }

  if (match[7] !== 'Z') {
    const offsetHours = Number(match[9]);
    const offsetMinutes = Number(match[10]);
    if (
      offsetHours > 14 ||
      offsetMinutes > 59 ||
      (offsetHours === 14 && offsetMinutes !== 0)
    ) {
      return false;
    }
  }

  return Number.isFinite(Date.parse(value));
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function hasControlCharacters(value: string): boolean {
  return Array.from(value).some((character) => character.charCodeAt(0) < 32);
}
