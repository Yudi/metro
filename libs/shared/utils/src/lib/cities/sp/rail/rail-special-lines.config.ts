import { SAO_PAULO_CITY } from '@metro/shared/cities';

export const SPECIAL_RAIL_TIMEZONE = SAO_PAULO_CITY.timeZone;

export const SPECIAL_RAIL_LINE_CODES = {
  EXPRESSO_AEROPORTO: 'EA',
  EXPRESSO_LINHA_10: '10X',
  AEROMOVEL_GRU: 'GRU',
} as const;

export type SpecialRailLineCode =
  (typeof SPECIAL_RAIL_LINE_CODES)[keyof typeof SPECIAL_RAIL_LINE_CODES];

export const SPECIAL_RAIL_LINE_KEYWORDS = {
  EXPRESSO_AEROPORTO: 'Expresso Aeroporto',
  EXPRESSO: 'Expresso',
} as const;

export const EXPRESSO_AEROPORTO_SCHEDULE = {
  firstDeparture: '05:00',
  lastDeparture: '00:00',
  weekdayIntervalMinutes: 60,
  sundayIntervalMinutes: 30,
} as const;

export const EXPRESSO_AEROPORTO_QUERY_MARGIN_MINUTES = 40;

const EXPRESSO_LINHA_10_ROUTES = [
  {
    period: 'Manhã',
    origin: 'Santo André',
    destination: 'Tamanduateí',
    stops: ['São Caetano'],
    times: ['06:00', '06:20', '07:00', '07:20', '08:00', '08:20', '09:00'],
  },
  {
    period: 'Manhã',
    origin: 'Santo André',
    destination: 'Brás',
    stops: ['São Caetano', 'Tamanduateí'],
    times: ['05:40', '06:40', '07:40', '08:40'],
  },
  {
    period: 'Manhã',
    origin: 'Tamanduateí',
    destination: 'Santo André',
    stops: [],
    times: ['06:10', '06:30', '07:10', '07:30', '08:10', '08:30'],
  },
  {
    period: 'Manhã',
    origin: 'Brás',
    destination: 'Santo André',
    stops: ['Tamanduateí'],
    times: ['05:58', '06:58', '07:58'],
  },
  {
    period: 'Tarde',
    origin: 'Santo André',
    destination: 'Tamanduateí',
    stops: [],
    times: ['16:30', '17:10', '17:30', '18:10', '18:30', '19:10', '19:30'],
  },
  {
    period: 'Tarde',
    origin: 'Santo André',
    destination: 'Brás',
    stops: ['Tamanduateí'],
    times: ['16:32', '17:32', '18:32', '19:32'],
  },
  {
    period: 'Tarde',
    origin: 'Tamanduateí',
    destination: 'Santo André',
    stops: ['São Caetano'],
    times: ['16:00', '16:20', '16:40', '17:00', '17:20', '17:40', '18:00', '18:20', '18:40', '19:00', '19:20'],
  },
  {
    period: 'Tarde',
    origin: 'Brás',
    destination: 'Santo André',
    stops: ['Tamanduateí', 'São Caetano'],
    times: ['15:55', '16:55', '17:55', '18:55'],
  },
] as const;

const departuresByOrigin = [...new Set(EXPRESSO_LINHA_10_ROUTES.map((route) => route.origin))].map(
  (origin) => ({
    origin,
    times: EXPRESSO_LINHA_10_ROUTES
      .filter((route) => route.origin === origin)
      .flatMap((route) => route.times)
      .sort(),
  }),
);

export const EXPRESSO_LINHA_10_SCHEDULE = {
  routes: EXPRESSO_LINHA_10_ROUTES,
  departuresByOrigin,
  weekdaysOnly: true,
  closedUntil: '04:00',
  closedAfter: '20:00',
} as const;

export const EXPRESSO_LINHA_10_QUERY_MARGIN_MINUTES = 20;

function toScheduleMinutes(time: string): number {
  const [hour, minute] = time.split(':').map(Number);
  return hour * 60 + minute;
}

const afternoonDepartures = EXPRESSO_LINHA_10_ROUTES
  .filter((route) => route.period === 'Tarde')
  .flatMap((route) => route.times)
  .map(toScheduleMinutes);
const lastMorningDeparture = Math.max(
  ...EXPRESSO_LINHA_10_ROUTES
    .filter((route) => route.period === 'Manhã')
    .flatMap((route) => route.times)
    .map(toScheduleMinutes),
);
const lastAfternoonDeparture = Math.max(...afternoonDepartures);

const WEEKDAY_NAMES = new Set(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);

function getSaoPauloScheduleTime(now: Date): {
  weekday: string;
  minutes: number;
} {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: SPECIAL_RAIL_TIMEZONE,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const valueFor = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? '';

  return {
    weekday: valueFor('weekday'),
    minutes:
      Number.parseInt(valueFor('hour'), 10) * 60 +
      Number.parseInt(valueFor('minute'), 10),
  };
}

export function isExpressoAeroportoScheduledAt(
  now: Date,
  marginMinutes: number = EXPRESSO_AEROPORTO_QUERY_MARGIN_MINUTES,
): boolean {
  const { weekday, minutes } = getSaoPauloScheduleTime(now);
  const intervalMinutes =
    weekday === 'Sun'
      ? EXPRESSO_AEROPORTO_SCHEDULE.sundayIntervalMinutes
      : EXPRESSO_AEROPORTO_SCHEDULE.weekdayIntervalMinutes;
  const departures = Array.from(
    { length: 1 + (24 * 60 - 5 * 60) / intervalMinutes },
    (_, index) => 5 * 60 + index * intervalMinutes,
  );
  const timelineMinutes = [minutes, minutes + 24 * 60];

  return departures.some((departure) =>
    timelineMinutes.some(
      (currentMinute) => Math.abs(currentMinute - departure) <= marginMinutes,
    ),
  );
}

export function getExpressoLinha10DepartureTime(now: Date, isHoliday = false): string | null {
  const { weekday, minutes } = getSaoPauloScheduleTime(now);
  if (isHoliday || !WEEKDAY_NAMES.has(weekday)) {
    return null;
  }

  const hour = String(Math.floor(minutes / 60)).padStart(2, '0');
  const minute = String(minutes % 60).padStart(2, '0');
  return `${hour}:${minute}`;
}

export function getExpressoLinha10DefaultPeriod(
  now: Date,
  isHoliday = false,
): 'Manhã' | 'Tarde' {
  const { weekday, minutes } = getSaoPauloScheduleTime(now);
  if (
    !isHoliday &&
    WEEKDAY_NAMES.has(weekday) &&
    minutes > lastMorningDeparture &&
    minutes <= lastAfternoonDeparture
  ) {
    return 'Tarde';
  }

  return 'Manhã';
}

export function isExpressoLinha10ScheduledAt(
  now: Date,
  marginMinutes: number = EXPRESSO_LINHA_10_QUERY_MARGIN_MINUTES,
): boolean {
  const { weekday, minutes } = getSaoPauloScheduleTime(now);

  if (EXPRESSO_LINHA_10_SCHEDULE.weekdaysOnly && !WEEKDAY_NAMES.has(weekday)) {
    return false;
  }

  return EXPRESSO_LINHA_10_ROUTES.some((route) =>
    route.times.some(
      (departure) => Math.abs(minutes - toScheduleMinutes(departure)) <= marginMinutes,
    ),
  );
}

export const AEROMOVEL_GRU_OPERATION = {
  weekdayOpenFrom: '04:00',
  weekendOpenFrom: '04:00',
  openUntil: '00:00',
} as const;

export const TRANSFER_CPTM_METRO_INFO = {
  id: 'transfer-cptm-metro',
  title: 'Transferência CPTM e Metrô',
  subtitle: 'Tatuapé e Itaquera',
  badgeIcon: 'transit_ticket',
  operationStart: '04:00',
  operationEnd: '00:00',
  weekdayFreeWindows: [
    { start: '10:00', end: '17:00' },
    { start: '20:00', end: '00:00' },
  ],
} as const;

export const TRANSFER_CPTM_METRO_STATUS_LABELS = {
  FREE: 'Gratuita',
  PAID: 'Tarifada',
  CLOSED: 'Encerrada',
} as const;
