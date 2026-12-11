// GENERATED from src/shared/reminders.ts by tools/sync-shared.mjs — do not edit.
// Which reminders are due, and whether a notification may be pushed right now.
// Pure: used by the "notify" Edge Function (a copy lives in supabase/functions/notify/_shared)
// and by the app's tests.
import { describeDate, nextReminder, todayIn, type DateValue, type ReminderPrefs } from './dates.ts';
import { plainText } from './links.ts';

export interface NotifyPrefs extends ReminderPrefs {
  timezone: string;
  types: { reminder: boolean; invite: boolean; friend: boolean; message: boolean };
  quiet: { on: boolean; start: string; end: string };
}

export const DEFAULT_NOTIFY: Omit<NotifyPrefs, 'timezone'> = {
  defaultTime: '09:00',
  defaultOffset: 0,
  types: { reminder: true, invite: true, friend: true, message: true },
  quiet: { on: false, start: '22:00', end: '07:00' },
};

/** Settings as stored in prefs.notify (+ prefs.timezone), with defaults filled in. */
export function notifyPrefs(prefs: Record<string, any> | null | undefined): NotifyPrefs {
  const n = (prefs?.notify ?? {}) as Partial<NotifyPrefs>;
  return {
    timezone: typeof prefs?.timezone === 'string' && prefs.timezone ? prefs.timezone : 'America/Chicago',
    defaultTime: /^\d{2}:\d{2}$/.test(n.defaultTime ?? '') ? n.defaultTime! : DEFAULT_NOTIFY.defaultTime,
    defaultOffset: Number.isFinite(n.defaultOffset) ? Number(n.defaultOffset) : DEFAULT_NOTIFY.defaultOffset,
    types: { ...DEFAULT_NOTIFY.types, ...(n.types ?? {}) },
    quiet: { ...DEFAULT_NOTIFY.quiet, ...(n.quiet ?? {}) },
  };
}

export interface Candidate {
  date_id: string;
  version_id: string;
  start_date: string;
  end_date: string | null;
  start_time: string | null;
  end_time: string | null;
  repeats_yearly: boolean;
  repeat?: DateValue['repeat'];
  repeat_until?: string | null;
  reminder_offset: number | null;
  created_at: string;
  note_id: string;
  note_title: string | null;
  is_central: boolean;
  folder_id: string;
  folder_name: string;
  entry_body: string | null;
  recipients: { user_id: string; prefs: Record<string, any> | null }[];
}

export interface NewNotification {
  user_id: string;
  kind: 'reminder';
  title: string;
  body: string;
  route: Record<string, string>;
  ref_key: string;
}

/** How far back a missed reminder is still sent (e.g. after the server was down). */
export const CATCH_UP_MS = 6 * 60 * 60 * 1000;

const hhmm = (t: string | null) => (t ? t.slice(0, 5) : null);

/** Reminders that are due now (fired at or before `now`, not before the date was made). */
export function dueReminders(candidates: Candidate[], now: number): NewNotification[] {
  const out: NewNotification[] = [];
  for (const c of candidates) {
    const v: DateValue = {
      start_date: c.start_date,
      end_date: c.end_date,
      start_time: hhmm(c.start_time),
      end_time: hhmm(c.end_time),
      repeats_yearly: c.repeats_yearly,
      repeat: c.repeat ?? null,
      repeat_until: c.repeat_until ?? null,
      reminder: true,
      reminder_offset: c.reminder_offset,
    };
    for (const r of c.recipients) {
      const p = notifyPrefs(r.prefs);
      const since = Math.max(now - CATCH_UP_MS, Date.parse(c.created_at) - 60_000);
      const next = nextReminder(v, p.timezone, p, since);
      if (!next || next.at > now) continue;
      const title = c.is_central ? c.folder_name : c.note_title ?? c.folder_name;
      const text = c.entry_body ? plainText(c.entry_body, false).trim() : '';
      const when = describeDate({ ...v, start_date: next.occurrence, end_date: null, reminder: false, repeats_yearly: false, repeat: null, repeat_until: null }, todayIn(p.timezone, now));
      out.push({
        user_id: r.user_id,
        kind: 'reminder',
        title,
        body: text ? `${when} · ${text.length > 120 ? `${text.slice(0, 117)}…` : text}` : when,
        route: c.is_central
          ? { name: 'folder', id: c.folder_id, mode: 'chat' }
          : { name: 'note', id: c.note_id, version: c.version_id },
        ref_key: `reminder:${c.date_id}:${next.occurrence}`,
      });
    }
  }
  return out;
}

/** Minutes since midnight of a time in a zone. */
function minutesIn(tz: string, now: number) {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(now));
  const g = (t: string) => Number(p.find((x) => x.type === t)!.value);
  return g('hour') * 60 + g('minute');
}
const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** May this notification be pushed now? (type switched on, not in quiet hours) */
export function pushAllowed(prefs: NotifyPrefs, kind: string, now: number): 'now' | 'later' | 'never' {
  const on = (prefs.types as Record<string, boolean>)[kind];
  if (on === false) return 'never';
  if (prefs.quiet.on) {
    const m = minutesIn(prefs.timezone, now);
    const s = toMin(prefs.quiet.start);
    const e = toMin(prefs.quiet.end);
    const inQuiet = s <= e ? m >= s && m < e : m >= s || m < e;
    if (inQuiet) return 'later';
  }
  return 'now';
}
