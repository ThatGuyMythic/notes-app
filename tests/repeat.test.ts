import { describe, expect, it } from 'vitest';
import { describeDate, nextReminder, occursOn, parseDateLine, parseDateText, resolveDate, zonedToUtc, type DateValue } from '../src/shared/dates';
import { dueReminders, type Candidate } from '../src/shared/reminders';

// Thursday, Dec 10 2026
const TODAY = '2026-12-10';
const r = (s: string) => {
  const spec = parseDateText(s);
  if ('error' in spec) return spec;
  return resolveDate(spec, TODAY);
};
const ok = (s: string) => {
  const v = r(s);
  if ('error' in v) throw new Error(`${s}: ${v.error}`);
  return v as DateValue;
};
const prefs = { defaultTime: '09:00', defaultOffset: 0 };
const TZ = 'America/Chicago';

describe('repeating dates', () => {
  it('reads the repeat words', () => {
    expect(ok('tomorrow 8am daily remind')).toMatchObject({ start_date: '2026-12-11', repeat: 'daily', repeat_until: null, reminder: true });
    expect(ok('every day 8am').repeat).toBe('daily');
    expect(ok('today weekdays').repeat).toBe('weekdays');
    expect(ok('every weekend 10am').repeat).toBe('weekends');
    expect(ok('12/15 weekly').repeat).toBe('weekly');
    expect(ok('12/15 monthly').repeat).toBe('monthly');
    expect(ok('12/25 yearly')).toMatchObject({ repeats_yearly: true, repeat: null });
  });

  it('"every monday" starts on the coming Monday', () => {
    expect(ok('every monday 9am remind')).toMatchObject({ start_date: '2026-12-14', repeat: 'weekly', start_time: '09:00' });
  });

  it('works out when it stops', () => {
    expect(ok('today daily for 5 days').repeat_until).toBe('2026-12-14');
    expect(ok('today daily 5 times').repeat_until).toBe('2026-12-14');
    expect(ok('today weekdays 5 times').repeat_until).toBe('2026-12-16'); // Thu Fri Mon Tue Wed
    expect(ok('today weekly for 2 weeks').repeat_until).toBe('2026-12-23');
    expect(ok('1/31 monthly 3 times').repeat_until).toBe('2027-03-31');
    expect(ok('today daily until 12/20').repeat_until).toBe('2026-12-20');
    expect(ok('today daily until jan 5').repeat_until).toBe('2027-01-05');
    expect(ok('12/25 yearly 3 times')).toMatchObject({ repeats_yearly: true, repeat_until: '2028-12-25' });
  });

  it('"for 5 days" alone means every day', () => {
    expect(ok('tomorrow 7am remind for 5 days')).toMatchObject({ repeat: 'daily', repeat_until: '2026-12-15', reminder: true });
  });

  it('refuses what makes no sense', () => {
    expect('error' in r('12/20-12/22 daily')).toBe(true);
    expect('error' in r('today daily until 12/1/2026')).toBe(true);
    expect('error' in r('today daily weekly')).toBe(true);
    expect('error' in r('12/25 yearly daily')).toBe(true);
  });

  it('text after the date stays text', () => {
    const x = parseDateLine('fri 7pm weekly dinner with Sam');
    expect('error' in x).toBe(false);
    if (!('error' in x)) {
      expect(x.rest).toBe('dinner with Sam');
      expect(x.spec.repeat).toBe('weekly');
    }
  });

  it('shows on the right days', () => {
    const wd = ok('today weekdays until 12/20');
    expect(['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-21'].map((d) => occursOn(wd, d))).toEqual([true, true, false, false, true, false]);
    const we = ok('12/12 weekends');
    expect(occursOn(we, '2026-12-13')).toBe(true);
    expect(occursOn(we, '2026-12-14')).toBe(false);
    const mo = ok('1/31 monthly');
    expect(occursOn(mo, '2027-02-28')).toBe(true);
    expect(occursOn(mo, '2027-03-31')).toBe(true);
    expect(occursOn(mo, '2027-03-30')).toBe(false);
    expect(occursOn(ok('12/9 daily'), '2026-12-08')).toBe(false);
  });

  it('describes them', () => {
    expect(describeDate(ok('every monday 9am remind'), TODAY)).toBe('Dec 14, 9am · every Monday · reminder');
    expect(describeDate(ok('today daily for 5 days'), TODAY)).toBe('Dec 10 · every day · until Dec 14');
  });

  it('reminds every time, then stops', () => {
    const v = ok('today 8am daily 3 times remind');
    const at = (day: string) => zonedToUtc(day, '08:00', TZ);
    expect(nextReminder(v, TZ, prefs, at('2026-12-10'))?.occurrence).toBe('2026-12-10');
    expect(nextReminder(v, TZ, prefs, at('2026-12-10') + 1)?.occurrence).toBe('2026-12-11');
    expect(nextReminder(v, TZ, prefs, at('2026-12-12'))?.occurrence).toBe('2026-12-12');
    expect(nextReminder(v, TZ, prefs, at('2026-12-12') + 1)).toBeNull();
    const w = ok('today 8am weekdays remind');
    expect(nextReminder(w, TZ, prefs, at('2026-12-11') + 1)?.occurrence).toBe('2026-12-14');
  });

  it('the sender makes one notification per day', () => {
    const v = ok('today 8am daily remind');
    const c: Candidate = {
      date_id: 'd1', version_id: 'v1', start_date: v.start_date, end_date: null, start_time: '08:00:00', end_time: null,
      repeats_yearly: false, repeat: 'daily', repeat_until: null, reminder_offset: null, created_at: '2026-12-09T00:00:00Z',
      note_id: 'n1', note_title: 'Pills', is_central: false, folder_id: 'f1', folder_name: 'Health', entry_body: 'take vitamins',
      recipients: [{ user_id: 'u1', prefs: { timezone: TZ } }],
    };
    const day2 = dueReminders([c], zonedToUtc('2026-12-11', '08:00', TZ) + 30_000);
    expect(day2.map((n) => n.ref_key)).toEqual(['reminder:d1:2026-12-11']);
    expect(day2[0].body).toBe('Dec 11, 8am · take vitamins');
  });
});
