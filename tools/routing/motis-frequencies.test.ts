import { describe, expect, it } from 'bun:test';
import { normalizeMotisFrequency } from './motis-frequencies';

const row = { trip_id: 'bus', start_time: '22:00:00', end_time: '22:59:00', headway_secs: '1200', exact_times: '0' };

describe('official MOTIS frequency compatibility', () => {
  it('preserves approximate service and restores the final partial interval', () => {
    expect(normalizeMotisFrequency(row)).toEqual({ ...row, end_time: '23:00:00' });
    expect(row.end_time).toBe('22:59:00');
    expect(normalizeMotisFrequency({ ...row, exact_times: '1' }).exact_times).toBe('1');
  });

  it('preserves aligned ends, short intervals, and times after midnight', () => {
    expect(normalizeMotisFrequency({ ...row, end_time: '23:00:00' }).end_time).toBe('23:00:00');
    expect(normalizeMotisFrequency({ ...row, end_time: '22:01:00' }).end_time).toBe('22:20:00');
    expect(normalizeMotisFrequency({ ...row, start_time: '25:00:00', end_time: '25:59:00' }).end_time).toBe('26:00:00');
  });

  it('produces exactly the patched departure set across interval boundaries', () => {
    for (let length = 1; length <= 120; length += 1) {
      for (let headway = 1; headway <= 30; headway += 1) {
        const format = (value: number) => `${Math.floor(value / 60).toString().padStart(2, '0')}:${(value % 60).toString().padStart(2, '0')}:00`;
        const result = normalizeMotisFrequency({ ...row, start_time: '00:00:00', end_time: format(length), headway_secs: String(headway * 60) });
        const [hour, minute] = result.end_time.split(':').map(Number);
        const stockCount = Math.floor((hour * 60 + minute) / headway);
        const departures = Array.from({ length: stockCount }, (_, index) => index * headway);
        expect(departures).toEqual(Array.from({ length: Math.ceil(length / headway) }, (_, index) => index * headway));
        expect(departures.every((departure) => departure < length)).toBe(true);
      }
    }
  });

  it('rejects invalid or empty service windows', () => {
    expect(() => normalizeMotisFrequency({ ...row, headway_secs: '0' })).toThrow();
    expect(() => normalizeMotisFrequency({ ...row, end_time: row.start_time })).toThrow();
    expect(() => normalizeMotisFrequency({ ...row, start_time: '22:90:00' })).toThrow();
  });
});
