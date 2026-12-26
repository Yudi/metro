import type { CsvRow, CsvTable } from './csv';

const MAX_SERVICE_RANGE_DAYS = 3_660;

export function activeDatesForService(
  serviceId: string,
  calendars: CsvTable | null,
  calendarDates: CsvTable | null,
): Set<string> {
  const calendar = calendars?.rows.find((row) => row['service_id'] === serviceId);
  const exceptions = calendarDates?.rows.filter((row) => row['service_id'] === serviceId) ?? [];
  const exceptionByDate = new Map<string, number>();
  for (const exception of exceptions) {
    const date = fromGtfsDate(exception['date']);
    const type = Number(exception['exception_type']);
    if (!date || (type !== 1 && type !== 2)) throw new Error(`invalid calendar_dates row for ${serviceId}`);
    if (exceptionByDate.has(date)) throw new Error(`duplicate calendar exception for ${serviceId}/${date}`);
    exceptionByDate.set(date, type);
  }
  const result = new Set<string>();
  if (calendar) {
    const start = fromGtfsDate(calendar['start_date']);
    const end = fromGtfsDate(calendar['end_date']);
    if (!start || !end || end < start) throw new Error(`invalid calendar range for ${serviceId}`);
    const rangeDays = daysBetween(start, end) + 1;
    if (rangeDays > MAX_SERVICE_RANGE_DAYS) {
      throw new Error(`calendar range for ${serviceId} exceeds ${MAX_SERVICE_RANGE_DAYS} days`);
    }
    for (let offset = 0; offset < rangeDays; offset += 1) {
      const date = addDays(start, offset);
      const exception = exceptionByDate.get(date);
      if (exception === 1 || (exception !== 2 && calendar[weekdayForDate(date)] === '1')) {
        result.add(date);
      }
    }
  }
  for (const [date, exception] of exceptionByDate) {
    if (exception === 1) result.add(date);
    else result.delete(date);
  }
  return result;
}

export function planServiceClones(
  tripById: Map<string, CsvRow>,
  tripCoverageById: Map<string, { dates: Set<string>; lineCode: string }>,
  calendars: CsvTable | null,
  calendarDates: CsvTable | null,
): {
  tripEdits: Map<string, { remove: boolean; serviceId: string }>;
  calendarRows: CsvRow[];
  calendarDateRows: CsvRow[];
  calendarHeaders: string[];
  calendarDateHeaders: string[];
  usedServiceIds: Set<string>;
} {
  const calendarRows = [...(calendars?.rows ?? [])];
  const calendarDateRows = [...(calendarDates?.rows ?? [])];
  const calendarHeaders = calendars?.headers ?? ['service_id', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'start_date', 'end_date'];
  const calendarDateHeaders = calendarDates?.headers ?? ['service_id', 'date', 'exception_type'];
  const tripEdits = new Map<string, { remove: boolean; serviceId: string }>();
  const cloneIds = new Map<string, string>();
  const existingIds = new Set([
    ...calendarRows.map((row) => row['service_id']),
    ...calendarDateRows.map((row) => row['service_id']),
  ]);

  for (const [tripId, coverage] of tripCoverageById) {
    const trip = tripById.get(tripId);
    if (!trip) continue;
    const originalServiceId = trip['service_id'];
    const activeDates = activeDatesForService(originalServiceId, calendars, calendarDates);
    const removedDates = new Set([...coverage.dates].filter((date) => activeDates.has(date)));
    if (removedDates.size === 0) continue;
    const remainingDates = [...activeDates].filter((date) => !removedDates.has(date));
    if (remainingDates.length === 0) {
      tripEdits.set(tripId, { remove: true, serviceId: originalServiceId });
      continue;
    }
    const sortedRemoved = [...removedDates].sort();
    const cloneKey = `${originalServiceId}\u0000${sortedRemoved.join(',')}`;
    let cloneId = cloneIds.get(cloneKey);
    if (!cloneId) {
      const suffix = hashId(cloneKey);
      cloneId = `${safeServiceId(originalServiceId)}__preferred_${suffix}`;
      if (existingIds.has(cloneId)) throw new Error(`generated service ID collision ${cloneId}`);
      existingIds.add(cloneId);
      cloneIds.set(cloneKey, cloneId);
      const baseCalendar = calendarRows.find((row) => row['service_id'] === originalServiceId);
      if (baseCalendar) calendarRows.push({ ...baseCalendar, service_id: cloneId });
      for (const exception of calendarDateRows.filter((row) => row['service_id'] === originalServiceId)) {
        if (!removedDates.has(fromGtfsDate(exception['date']) ?? '')) {
          calendarDateRows.push({ ...exception, service_id: cloneId });
        }
      }
      for (const date of sortedRemoved) {
        calendarDateRows.push({ service_id: cloneId, date: toGtfsDate(date), exception_type: '2' });
      }
    }
    tripEdits.set(tripId, { remove: false, serviceId: cloneId });
  }

  const updatedTrips = [...tripById.keys()].map((tripId) => {
    const trip = tripById.get(tripId);
    const edit = tripEdits.get(tripId);
    if (!trip || edit?.remove) return undefined;
    return edit?.serviceId ?? trip['service_id'];
  });
  const usedServiceIds = new Set(updatedTrips.filter((value): value is string => Boolean(value)));
  return { tripEdits, calendarRows, calendarDateRows, calendarHeaders, calendarDateHeaders, usedServiceIds };
}

function weekdayForDate(date: string): string {
  const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
  return ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][weekday];
}

function fromGtfsDate(value: string | undefined): string | undefined {
  if (!value || !/^\d{8}$/.test(value)) return undefined;
  const date = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`;
  return validIsoDate(date) ? date : undefined;
}

function validIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function toGtfsDate(value: string): string {
  if (!validIsoDate(value)) throw new Error(`invalid date ${value}`);
  return value.replaceAll('-', '');
}

export function addDays(date: string, count: number): string {
  const result = new Date(`${date}T00:00:00Z`);
  result.setUTCDate(result.getUTCDate() + count);
  return result.toISOString().slice(0, 10);
}

export function daysBetween(start: string, end: string): number {
  return Math.floor((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000);
}

function safeServiceId(value: string): string {
  if (!value || !/^[A-Za-z0-9:_-]{1,128}$/.test(value)) throw new Error(`invalid service ID ${value}`);
  return value;
}

function hashId(value: string): string {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

