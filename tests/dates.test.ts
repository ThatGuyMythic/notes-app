import { describe, expect, it } from 'vitest';
import { describeDate, monthGrid, nextReminder, occursOn, parseDateText, resolveDate, todayIn, zonedToUtc, type DateValue } from '../src/shared/dates';

const TODAY = '2026-12-09'; // a Wednesday
function d(text: string, today = TODAY) {
  const spec = parseDateText(text);
  if ('error' in spec) return spec;
  return resolveDate(spec, today);
}
const v = (x: ReturnType<typeof d>) => x as DateValue;

describe('date lines', () => {
  it('month/day, with and without a year', () => {
    expect(v(d('12/25')).start_date).toBe('2026-12-25');
    expect(v(d('12/25/2027')).start_date).toBe('2027-12-25');
    expect(v(d('1/5/27')).start_date).toBe('2027-01-05');
  });
  it('no year: the coming date, unless it was within the last 30 days', () => {
    expect(v(d('12/1')).start_date).toBe('2026-12-01');
    expect(v(d('1/5')).start_date).toBe('2027-01-05');
    expect(v(d('6/1')).start_date).toBe('2027-06-01');
    expect(v(d('11/15')).start_date).toBe('2026-11-15');
    expect(v(d('10/15')).start_date).toBe('2027-10-15');
  });
  it('month names', () => {
    expect(v(d('dec 25')).start_date).toBe('2026-12-25');
    expect(v(d('December 25th, 2027')).start_date).toBe('2027-12-25');
    expect(v(d('25 dec')).start_date).toBe('2026-12-25');
    expect(v(d('Sept 3')).start_date).toBe('2027-09-03');
  });
  it('ranges', () => {
    expect(v(d('12/20-12/27'))).toMatchObject({ start_date: '2026-12-20', end_date: '2026-12-27' });
    expect(v(d('12/20 - 12/27'))).toMatchObject({ end_date: '2026-12-27' });
    expect(v(d('12/20-27'))).toMatchObject({ end_date: '2026-12-27' });
    expect(v(d('dec 28 - jan 3'))).toMatchObject({ start_date: '2026-12-28', end_date: '2027-01-03' });
    expect(v(d('dec 20-27'))).toMatchObject({ end_date: '2026-12-27' });
  });
  it('times and time ranges', () => {
    expect(v(d('12/25 3pm'))).toMatchObject({ start_time: '15:00', end_time: null });
    expect(v(d('12/25 at 3:30 pm'))).toMatchObject({ start_time: '15:30' });
    expect(v(d('12/25 3-5pm'))).toMatchObject({ start_time: '15:00', end_time: '17:00' });
    expect(v(d('12/25 11am-1pm'))).toMatchObject({ start_time: '11:00', end_time: '13:00' });
    expect(v(d('12/25 15:00'))).toMatchObject({ start_time: '15:00' });
    expect(v(d('12/25 noon'))).toMatchObject({ start_time: '12:00' });
    expect(v(d('12am'))).toMatchObject({ start_date: TODAY, start_time: '00:00' });
  });
  it('yearly and remind (with an optional offset)', () => {
    expect(v(d('12/25 yearly'))).toMatchObject({ repeats_yearly: true, reminder: false });
    expect(v(d('12/25 3pm remind'))).toMatchObject({ reminder: true, reminder_offset: null });
    expect(v(d('12/25 3pm remind 30m'))).toMatchObject({ reminder: true, reminder_offset: 30 });
    expect(v(d('12/25 remind 1 day before'))).toMatchObject({ reminder: true, reminder_offset: 1440 });
    expect(v(d('remind 2h tomorrow 9am'))).toMatchObject({ start_date: '2026-12-10', start_time: '09:00', reminder_offset: 120 });
  });
  it('today, tomorrow and weekdays', () => {
    expect(v(d('today')).start_date).toBe(TODAY);
    expect(v(d('tomorrow')).start_date).toBe('2026-12-10');
    expect(v(d('fri')).start_date).toBe('2026-12-11');
    expect(v(d('wed')).start_date).toBe(TODAY);
    expect(v(d('next wed')).start_date).toBe('2026-12-16');
    expect(v(d('friday 7pm')).start_time).toBe('19:00');
  });
  it('errors', () => {
    expect(d('13/45')).toHaveProperty('error');
    expect(d('2/30')).toHaveProperty('error');
    expect(d('banana')).toHaveProperty('error');
    expect(d('12/27-12/20')).toHaveProperty('error');
    expect(d('')).toHaveProperty('error');
    expect(d('12/25 5pm-3pm')).toHaveProperty('error');
  });
  it('describes dates', () => {
    expect(describeDate(v(d('12/25 3-5pm remind')), TODAY)).toBe('Dec 25, 3pm–5pm · reminder');
    expect(describeDate(v(d('12/20-27')), TODAY)).toBe('Dec 20–27');
    expect(describeDate(v(d('dec 28 - jan 3')), TODAY)).toBe('Dec 28 – Jan 3, 2027');
    expect(describeDate(v(d('3/4/2027 yearly remind 1d')), TODAY)).toBe('Mar 4 · yearly · reminder 1 day before');
  });
});

describe('calendar', () => {
  it('ranges and yearly repeats', () => {
    const r = v(d('12/30-1/2'));
    expect(['2026-12-29', '2026-12-30', '2027-01-02', '2027-01-03'].map((x) => occursOn(r, x))).toEqual([false, true, true, false]);
    const b = v(d('3/4/2027 yearly'));
    expect(occursOn(b, '2027-03-04')).toBe(true);
    expect(occursOn(b, '2031-03-04')).toBe(true);
    expect(occursOn(b, '2026-03-04')).toBe(false);
    const ny = v(d('12/31/2026-1/1/2027 yearly'));
    expect(occursOn(ny, '2029-01-01')).toBe(true);
  });
  it('month grid starts on Sunday, 6 weeks', () => {
    const g = monthGrid(2026, 12);
    expect(g).toHaveLength(42);
    expect(g[0]).toBe('2026-11-29');
    expect(g[2]).toBe('2026-12-01');
  });
});

describe('reminders', () => {
  const prefs = { defaultTime: '09:00', defaultOffset: 0 };
  const tz = 'America/Chicago';
  it('wall-clock time in a zone, across daylight saving', () => {
    expect(new Date(zonedToUtc('2026-12-25', '15:00', tz)).toISOString()).toBe('2026-12-25T21:00:00.000Z');
    expect(new Date(zonedToUtc('2027-07-04', '15:00', tz)).toISOString()).toBe('2027-07-04T20:00:00.000Z');
    expect(todayIn(tz, Date.parse('2026-12-10T03:00:00Z'))).toBe('2026-12-09');
  });
  it('fires at the time minus the offset; all-day dates use the default time', () => {
    const at = (text: string, after = Date.parse('2026-12-09T12:00:00Z')) => {
      const r = nextReminder(v(d(text)), tz, prefs, after);
      return r && new Date(r.at).toISOString();
    };
    expect(at('12/25 3pm remind')).toBe('2026-12-25T21:00:00.000Z');
    expect(at('12/25 3pm remind 30m')).toBe('2026-12-25T20:30:00.000Z');
    expect(at('12/25 remind')).toBe('2026-12-25T15:00:00.000Z');
    expect(at('12/25 3pm')).toBeNull();
    expect(at('12/1 3pm remind')).toBeNull(); // already past
    // yearly: the next one
    expect(at('3/4/2026 yearly remind')).toBe('2027-03-04T15:00:00.000Z');
  });
});
