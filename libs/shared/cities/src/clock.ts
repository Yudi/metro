import { Temporal } from '@js-temporal/polyfill';

// Separate entry point so the calendar polyfill stays out of the app shells.
export function localTime(instant: Date | number, timeZone: string) {
  const ms = typeof instant === 'number' ? instant : instant.getTime();
  return Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(timeZone);
}

export function serviceDate(instant: Date | number, timeZone: string, offsetDays = 0): string {
  return localTime(instant, timeZone).toPlainDate().add({ days: offsetDays }).toString();
}

export function serviceDayBoundary(
  date: string,
  edge: 'start' | 'end',
  timeZone: string,
): Date {
  const day = Temporal.PlainDate.from(date);
  // A day can start after 00:00 and need not last exactly 24 hours.
  const boundary = edge === 'start'
    ? day.toZonedDateTime(timeZone)
    : day.add({ days: 1 }).toZonedDateTime(timeZone).subtract({ milliseconds: 1 });
  return new Date(boundary.epochMilliseconds);
}

/** Interpret a local date and clock time without using the device's offset. */
export function localDateTimeToIso(value: string, timeZone: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::[0-5]\d(?:\.\d{1,9})?)?$/.test(value)) {
    return null;
  }
  try {
    const local = Temporal.PlainDateTime.from(value);
    const zoned = local.toZonedDateTime(timeZone);
    // Reject nonexistent local times in a daylight-saving gap.
    if (!zoned.toPlainDateTime().equals(local)) return null;
    return new Date(zoned.epochMilliseconds).toISOString();
  } catch {
    return null;
  }
}
