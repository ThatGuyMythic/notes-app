// GENERATED from src/shared/dates.ts by tools/sync-shared.mjs — do not edit.
// Dates: "@12/25", "@dec 25 3pm remind", "@12/20-12/27", "@12/25 yearly".
// Pure functions shared by the app, the reminder sender and (later) the texting number.

export interface DayRef {
  y?: number;
  m: number;
  d: number;
}

/** What a date line says, before the year is worked out. */
export interface DateSpec {
  start: DayRef | { rel: number } /* days from today */ | { weekday: number; next: boolean };
  end?: DayRef | { sameMonthDay: number };
  startTime?: string; // "HH:MM"
  endTime?: string;
  yearly: boolean;
  remind: boolean;
  /** Minutes before; null = the default from Settings. */
  offset: number | null;
}

/** A date as stored (note_dates row without ids). */
export interface DateValue {
  start_date: string; // YYYY-MM-DD
  end_date: string | null;
  start_time: string | null; // HH:MM
  end_time: string | null;
  repeats_yearly: boolean;
  reminder: boolean;
  reminder_offset: number | null;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\.?';
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const WEEKDAY_RE = /^(sun|mon|tue|wed|thu|fri|sat)[a-z]*$/;
const ORD = '(?:st|nd|rd|th)?';
const monthIndex = (s: string) => MONTHS.indexOf(s.slice(0, 3)) + 1;

const pad = (n: number) => String(n).padStart(2, '0');
export const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
export function parseYmd(s: string) {
  const [y, m, d] = s.split('-').map(Number);
  return { y, m, d };
}
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
export function addDays(date: string, n: number) {
  const { y, m, d } = parseYmd(date);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return ymd(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
}
export function daysBetween(a: string, b: string) {
  const A = parseYmd(a);
  const B = parseYmd(b);
  return Math.round((Date.UTC(B.y, B.m - 1, B.d) - Date.UTC(A.y, A.m - 1, A.d)) / 86_400_000);
}
const weekdayOf = (date: string) => {
  const { y, m, d } = parseYmd(date);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
};

function fullYear(y: string | undefined) {
  if (!y) return undefined;
  const n = Number(y);
  return y.length <= 2 ? 2000 + n : n;
}

/** "3pm", "3:30pm", "15:00", "noon" -> "HH:MM" (null if not a time). */
function parseTime(s: string, ampmHint?: string): string | null {
  if (s === 'noon') return '12:00';
  if (s === 'midnight') return '00:00';
  const m = /^(\d{1,2})(?::(\d{2}))?(am|pm|a|p)?$/.exec(s);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  const ap = m[3] ?? ampmHint;
  if (!m[2] && !ap) return null; // a bare number isn't a time
  if (min > 59) return null;
  if (ap) {
    if (h < 1 || h > 12) return null;
    if (ap.startsWith('p') && h !== 12) h += 12;
    if (ap.startsWith('a') && h === 12) h = 0;
  } else if (h > 23) return null;
  return `${pad(h)}:${pad(min)}`;
}

/** "3pm-5pm", "3-5pm", "15:00-17:30" */
function parseTimeRange(tok: string): { start: string; end?: string } | null {
  const parts = tok.split('-');
  if (parts.length === 1) {
    const t = parseTime(parts[0]);
    return t ? { start: t } : null;
  }
  if (parts.length !== 2) return null;
  const endAp = /(am|pm|a|p)$/.exec(parts[1])?.[1];
  const startAp = /(am|pm|a|p)$/.exec(parts[0])?.[1];
  if (!endAp && !startAp && !parts[0].includes(':') && !parts[1].includes(':')) return null;
  const start = parseTime(parts[0], startAp ? undefined : endAp);
  const end = parseTime(parts[1], endAp ? undefined : startAp);
  return start && end ? { start, end } : null;
}

/** "10m", "30 min", "1h", "2 hours", "1d", "1 day" -> minutes */
function parseOffset(tokens: string[]): { minutes: number; used: number } | null {
  const re = /^(\d{1,3})(m|min|mins|minutes?|h|hr|hrs|hours?|d|days?|w|wk|weeks?)$/;
  let joined = tokens[0] ?? '';
  let m = re.exec(joined);
  if (!m && /^\d{1,3}$/.test(joined) && tokens[1]) {
    joined += tokens[1];
    m = re.exec(joined);
  }
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2][0];
  const minutes = unit === 'm' ? n : unit === 'h' ? n * 60 : unit === 'd' ? n * 1440 : n * 10080;
  return { minutes, used: joined === tokens[0] ? 1 : 2 };
}

/** Parses the text after "@". */
export function parseDateText(raw: string): DateSpec | { error: string } {
  const bad = { error: `"@${raw.trim()}" isn't a date I understand. Try @12/25, @dec 25 3pm, @12/20-12/27 or @12/25 yearly remind.` };
  let s = raw.toLowerCase().trim().replace(/,/g, ' ').replace(/\s+/g, ' ');
  s = s.replace(/\s*-\s*/g, '-').replace(/(\d) (am|pm)\b/g, '$1$2').replace(/\bat\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return { error: 'Type a date after @, like @12/25.' };
  let tokens = s.split(' ');
  const spec: DateSpec = { start: { rel: 0 }, yearly: false, remind: false, offset: null };

  // flags
  const rest: string[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === 'yearly' || t === 'annually' || (t === 'every' && tokens[i + 1] === 'year')) {
      spec.yearly = true;
      if (t === 'every') i++;
      continue;
    }
    if (t === 'remind' || t === 'reminder' || t === 'remindme') {
      spec.remind = true;
      const off = parseOffset(tokens.slice(i + 1));
      if (off) {
        spec.offset = off.minutes;
        i += off.used;
        if (tokens[i + 1] === 'before' || tokens[i + 1] === 'early') i++;
      }
      continue;
    }
    rest.push(t);
  }
  tokens = rest;

  // times (must have am/pm or ":" so "20-27" stays a day range)
  const dateTokens: string[] = [];
  for (const t of tokens) {
    const tr = /[ap]m?$|:|^noon$|^midnight$/.test(t) && !/^\d{1,2}\/\d/.test(t) ? parseTimeRange(t) : null;
    if (tr) {
      if (spec.startTime) return bad;
      spec.startTime = tr.start;
      spec.endTime = tr.end;
    } else dateTokens.push(t);
  }
  const d = dateTokens.join(' ');
  if (!d) return spec.startTime ? spec : bad; // time only: today

  let m: RegExpExecArray | null;
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(d))) {
    spec.start = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  } else if ((m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?(?:-(?:(\d{1,2})\/(\d{1,2})(?:\/(\d{2}|\d{4}))?|(\d{1,2})))?$/.exec(d))) {
    spec.start = { y: fullYear(m[3]), m: Number(m[1]), d: Number(m[2]) };
    if (m[4]) spec.end = { y: fullYear(m[6]), m: Number(m[4]), d: Number(m[5]) };
    else if (m[7]) spec.end = { sameMonthDay: Number(m[7]) };
  } else if ((m = new RegExp(`^${MONTH_RE} (\\d{1,2})${ORD}(?: (\\d{4}))?(?:-(?:${MONTH_RE} )?(\\d{1,2})${ORD}(?: (\\d{4}))?)?$`).exec(d))) {
    spec.start = { y: fullYear(m[3]), m: monthIndex(m[1]), d: Number(m[2]) };
    if (m[5] && m[4]) spec.end = { y: fullYear(m[6]), m: monthIndex(m[4]), d: Number(m[5]) };
    else if (m[5]) spec.end = { sameMonthDay: Number(m[5]) };
  } else if ((m = new RegExp(`^(\\d{1,2})${ORD} ${MONTH_RE}(?: (\\d{4}))?$`).exec(d))) {
    spec.start = { y: fullYear(m[3]), m: monthIndex(m[2]), d: Number(m[1]) };
  } else if (d === 'today') {
    spec.start = { rel: 0 };
  } else if (d === 'tomorrow' || d === 'tmrw' || d === 'tmr') {
    spec.start = { rel: 1 };
  } else if ((m = /^(next )?([a-z]+)$/.exec(d)) && WEEKDAY_RE.test(m[2])) {
    spec.start = { weekday: DAYS.indexOf(m[2].slice(0, 3)), next: !!m[1] };
  } else {
    return bad;
  }
  return spec;
}

/**
 * A whole "@..." line. Words after the date that aren't part of it become text:
 * "@fri 7pm dinner with Sam" -> Friday 7pm, text "dinner with Sam".
 */
export function parseDateLine(after: string): { spec: DateSpec; rest: string | null } | { error: string } {
  const full = parseDateText(after);
  if (!('error' in full)) return { spec: full, rest: null };
  const words = after.trim().split(/\s+/);
  for (let n = words.length - 1; n >= 1; n--) {
    const spec = parseDateText(words.slice(0, n).join(' '));
    if (!('error' in spec)) return { spec, rest: words.slice(n).join(' ') };
  }
  return full;
}

const valid = (y: number, m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && d <= daysIn(y, m);

/**
 * Works out the actual date. A date without a year is the coming one, unless it
 * was within the last 30 days (so "@12/1" on Dec 9 means this Dec 1).
 */
export function resolveDate(spec: DateSpec, today: string): DateValue | { error: string } {
  const t = parseYmd(today);
  let start: string;
  if ('rel' in spec.start) start = addDays(today, spec.start.rel);
  else if ('weekday' in spec.start) {
    let n = (spec.start.weekday - weekdayOf(today) + 7) % 7;
    // "fri" is today if today is Friday; "next fri" is always a later one
    if (spec.start.next && n === 0) n = 7;
    start = addDays(today, n);
  } else {
    const { m, d } = spec.start;
    let y = spec.start.y ?? t.y;
    if (spec.start.y === undefined) {
      if (valid(y, m, d) && daysBetween(ymd(y, m, d), today) > 30) y += 1;
      if (!valid(y, m, d) && m === 2 && d === 29) {
        // the next Feb 29
        while (!valid(y, m, d)) y++;
      }
    }
    if (!valid(y, m, d)) return { error: `${m}/${d} isn't a real date.` };
    start = ymd(y, m, d);
  }
  let end: string | null = null;
  if (spec.end) {
    const s = parseYmd(start);
    if ('sameMonthDay' in spec.end) {
      if (!valid(s.y, s.m, spec.end.sameMonthDay)) return { error: 'The end of that range isn\'t a real date.' };
      end = ymd(s.y, s.m, spec.end.sameMonthDay);
    } else {
      let y = spec.end.y ?? s.y;
      // "dec 28 - jan 3" crosses into the next year
      if (spec.end.y === undefined && spec.end.m < s.m) y++;
      if (!valid(y, spec.end.m, spec.end.d)) return { error: `${spec.end.m}/${spec.end.d} isn't a real date.` };
      end = ymd(y, spec.end.m, spec.end.d);
    }
    if (end < start) return { error: 'A date range has to end after it starts.' };
    if (daysBetween(start, end) > 366) return { error: 'A date range can be at most a year long.' };
    if (end === start) end = null;
  }
  if (spec.endTime && spec.startTime && spec.endTime <= spec.startTime && !end) {
    return { error: 'The end time has to be after the start time.' };
  }
  return {
    start_date: start,
    end_date: end,
    start_time: spec.startTime ?? null,
    end_time: spec.endTime ?? null,
    repeats_yearly: spec.yearly,
    reminder: spec.remind,
    reminder_offset: spec.offset,
  };
}

// ---------------------------------------------------------------------------
// Showing dates

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function fmtTime(t: string) {
  const [h, m] = t.split(':').map(Number);
  const ap = h < 12 ? 'am' : 'pm';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m ? `${h12}:${pad(m)}${ap}` : `${h12}${ap}`;
}

export function fmtDay(date: string, today?: string) {
  const { y, m, d } = parseYmd(date);
  const sameYear = today ? parseYmd(today).y === y : false;
  return `${MON[m - 1]} ${d}${sameYear ? '' : `, ${y}`}`;
}

export function fmtOffset(min: number) {
  if (min === 0) return 'at the time';
  if (min % 1440 === 0) return `${min / 1440} day${min === 1440 ? '' : 's'} before`;
  if (min % 60 === 0) return `${min / 60} hour${min === 60 ? '' : 's'} before`;
  return `${min} min before`;
}

/** "Dec 25, 3–5pm · yearly · reminder" */
export function describeDate(v: DateValue, today?: string) {
  const parts: string[] = [];
  let day = fmtDay(v.start_date, today);
  if (v.end_date) {
    const a = parseYmd(v.start_date);
    const b = parseYmd(v.end_date);
    day += a.y === b.y && a.m === b.m ? `–${b.d}` : ` – ${fmtDay(v.end_date, today)}`;
  }
  if (v.repeats_yearly) day = day.replace(/, \d{4}/g, '');
  parts.push(day);
  if (v.start_time) parts[0] += `, ${fmtTime(v.start_time)}${v.end_time ? `–${fmtTime(v.end_time)}` : ''}`;
  if (v.repeats_yearly) parts.push('yearly');
  if (v.reminder) parts.push(v.reminder_offset ? `reminder ${fmtOffset(v.reminder_offset)}` : 'reminder');
  return parts.join(' · ');
}

// ---------------------------------------------------------------------------
// Calendar

/** Does this date fall on (or span) the given day? Yearly dates repeat every year. */
export function occursOn(v: Pick<DateValue, 'start_date' | 'end_date' | 'repeats_yearly'>, day: string): boolean {
  const end = v.end_date ?? v.start_date;
  if (!v.repeats_yearly) return day >= v.start_date && day <= end;
  if (day < v.start_date) return false;
  // shift the range to the year that could contain this day
  const dy = parseYmd(day).y;
  for (const y of [dy - 1, dy]) {
    const shift = y - parseYmd(v.start_date).y;
    if (shift < 0) continue;
    const s = shiftYears(v.start_date, shift);
    const e = shiftYears(end, shift);
    if (day >= s && day <= e) return true;
  }
  return false;
}

function shiftYears(date: string, n: number) {
  const { y, m, d } = parseYmd(date);
  const yy = y + n;
  return ymd(yy, m, Math.min(d, daysIn(yy, m)));
}

/** The start of the occurrence that contains `day` (or null). */
export function occurrenceStart(v: Pick<DateValue, 'start_date' | 'end_date' | 'repeats_yearly'>, day: string): string | null {
  if (!occursOn(v, day)) return null;
  if (!v.repeats_yearly) return v.start_date;
  const dy = parseYmd(day).y;
  for (const y of [dy, dy - 1]) {
    const s = shiftYears(v.start_date, y - parseYmd(v.start_date).y);
    const e = shiftYears(v.end_date ?? v.start_date, y - parseYmd(v.start_date).y);
    if (day >= s && day <= e) return s;
  }
  return null;
}

/** Days of a month grid: 6 weeks starting on Sunday. */
export function monthGrid(year: number, month: number) {
  const first = ymd(year, month, 1);
  const start = addDays(first, -weekdayOf(first));
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

// ---------------------------------------------------------------------------
// Reminders

/** Wall-clock time in a time zone -> UTC milliseconds. */
export function zonedToUtc(date: string, time: string, tz: string): number {
  const { y, m, d } = parseYmd(date);
  const [hh, mm] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  // how far the zone is from UTC at that moment (twice, for DST edges)
  const offset = (ms: number) => {
    const p = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    }).formatToParts(new Date(ms));
    const g = (t: string) => Number(p.find((x) => x.type === t)!.value);
    return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute')) - ms;
  };
  let t = guess - offset(guess);
  t = guess - offset(t);
  return t;
}

/** Today's date in a time zone. */
export function todayIn(tz: string, now = Date.now()) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
  return p; // en-CA gives YYYY-MM-DD
}

export interface ReminderPrefs {
  /** Time of day for dates without a time, "HH:MM". */
  defaultTime: string;
  /** Minutes before, when the date didn't say. */
  defaultOffset: number;
}

/**
 * When the reminder for one occurrence fires (UTC ms), for occurrences starting
 * from `fromDay`. Returns the next one at or after `after`, or null.
 */
export function nextReminder(
  v: DateValue,
  tz: string,
  prefs: ReminderPrefs,
  after: number,
): { at: number; occurrence: string } | null {
  if (!v.reminder) return null;
  const offset = v.reminder_offset ?? (v.start_time ? prefs.defaultOffset : 0);
  const fire = (day: string) => zonedToUtc(day, v.start_time ?? prefs.defaultTime, tz) - offset * 60_000;
  if (!v.repeats_yearly) {
    const at = fire(v.start_date);
    return at >= after ? { at, occurrence: v.start_date } : null;
  }
  const startYear = parseYmd(v.start_date).y;
  const fromYear = Math.max(startYear, new Date(after).getUTCFullYear() - 1);
  for (let y = fromYear; y <= fromYear + 2; y++) {
    const day = shiftYears(v.start_date, y - startYear);
    const at = fire(day);
    if (at >= after) return { at, occurrence: day };
  }
  return null;
}
