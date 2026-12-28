import { localDateTimeToIso, serviceDate, serviceDayBoundary } from './clock';

describe('city clocks', () => {
  it('resolves day boundaries in the service area regardless of the host clock', () => {
    const now = new Date('2027-01-01T03:30Z');
    expect(serviceDate(now, 'America/Sao_Paulo')).toBe('2027-01-01');
    expect(serviceDate(now, 'America/Manaus')).toBe('2026-12-31');
    expect(serviceDate(now, 'America/Manaus', -7)).toBe('2026-12-24');
    expect(serviceDayBoundary('2026-12-31', 'end', 'America/Manaus').toISOString())
      .toBe('2027-01-01T03:59:59.999Z');
  });

  it('computes the end of a short day from the next local day', () => {
    const zone = 'America/New_York';
    const start = serviceDayBoundary('2026-03-08', 'start', zone);
    const end = serviceDayBoundary('2026-03-08', 'end', zone);
    expect(end.getTime() + 1 - start.getTime()).toBe(23 * 3_600_000);
    expect(localDateTimeToIso('2026-03-08T02:10', zone)).toBeNull();
    expect(localDateTimeToIso('2026-03-08 03:15:10.001', zone)).toBe('2026-03-08T07:15:10.001Z');
  });

  it('rejects nonexistent calendar dates and offsets passed as local time', () => {
    expect(localDateTimeToIso('2026-02-29T11:11', 'UTC')).toBeNull();
    expect(localDateTimeToIso('2026-01-01T25:10', 'UTC')).toBeNull();
    expect(localDateTimeToIso('2026-01-01T10:00-03:00', 'UTC')).toBeNull();
  });
});
