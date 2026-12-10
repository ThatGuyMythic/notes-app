import { describe, expect, it } from 'vitest';
import { dueReminders, notifyPrefs, pushAllowed, type Candidate } from '../src/shared/reminders';

const base: Candidate = {
  date_id: 'd1', version_id: 'v1', start_date: '2026-12-25', end_date: null, start_time: '15:00:00', end_time: null,
  repeats_yearly: false, reminder_offset: null, created_at: '2026-12-01T00:00:00Z',
  note_id: 'n1', note_title: 'party', is_central: false, folder_id: 'f1', folder_name: 'work',
  entry_body: 'bring ⟦n:n2|cake⟧', recipients: [{ user_id: 'u1', prefs: { timezone: 'America/Chicago' } }],
};
const at = (iso: string) => Date.parse(iso);

describe('due reminders', () => {
  it('fires at the time (in the person’s time zone), not before', () => {
    expect(dueReminders([base], at('2026-12-25T20:59:00Z'))).toEqual([]);
    const [n] = dueReminders([base], at('2026-12-25T21:00:30Z'));
    expect(n).toMatchObject({ user_id: 'u1', title: 'party', body: 'Dec 25, 3pm · bring cake', ref_key: 'reminder:d1:2026-12-25' });
    expect(n.route).toEqual({ name: 'note', id: 'n1', version: 'v1' });
  });
  it('uses the offset and the person’s default time for all-day dates', () => {
    expect(dueReminders([{ ...base, reminder_offset: 60 }], at('2026-12-25T20:00:00Z'))).toHaveLength(1);
    const allDay = { ...base, start_time: null, recipients: [{ user_id: 'u1', prefs: { timezone: 'America/Chicago', notify: { defaultTime: '08:00' } } }] };
    expect(dueReminders([allDay], at('2026-12-25T13:59:00Z'))).toHaveLength(0);
    expect(dueReminders([allDay], at('2026-12-25T14:00:00Z'))).toHaveLength(1);
  });
  it('catches up for a few hours, then gives up; a date made after its time never fires', () => {
    expect(dueReminders([base], at('2026-12-26T02:00:00Z'))).toHaveLength(1);
    expect(dueReminders([base], at('2026-12-26T04:00:00Z'))).toHaveLength(0);
    expect(dueReminders([{ ...base, created_at: '2026-12-25T22:00:00Z' }], at('2026-12-25T22:01:00Z'))).toHaveLength(0);
  });
  it('yearly reminders fire every year with a key per year', () => {
    const y = { ...base, start_date: '2020-12-25', repeats_yearly: true, created_at: '2020-01-01T00:00:00Z' };
    expect(dueReminders([y], at('2026-12-25T21:05:00Z'))[0].ref_key).toBe('reminder:d1:2026-12-25');
  });
  it('every recipient gets one, in their own time zone', () => {
    const two = { ...base, recipients: [{ user_id: 'u1', prefs: { timezone: 'America/Chicago' } }, { user_id: 'u2', prefs: { timezone: 'America/New_York' } }] };
    expect(dueReminders([two], at('2026-12-25T20:00:30Z')).map((n) => n.user_id)).toEqual(['u2']);
  });
  it('a reminder in a folder chat opens the folder', () => {
    expect(dueReminders([{ ...base, is_central: true, note_title: null }], at('2026-12-25T21:01:00Z'))[0]).toMatchObject({ title: 'work', route: { name: 'folder', id: 'f1', mode: 'chat' } });
  });
});

describe('push rules', () => {
  const p = notifyPrefs({ timezone: 'America/Chicago', notify: { quiet: { on: true, start: '22:00', end: '07:00' }, types: { invite: false } } });
  it('quiet hours wait; switched-off types never push', () => {
    expect(pushAllowed(p, 'reminder', at('2026-12-25T05:00:00Z'))).toBe('later'); // 11pm Chicago
    expect(pushAllowed(p, 'reminder', at('2026-12-25T14:00:00Z'))).toBe('now'); // 8am
    expect(pushAllowed(p, 'invite', at('2026-12-25T14:00:00Z'))).toBe('never');
  });
  it('defaults', () => {
    expect(notifyPrefs(null)).toMatchObject({ defaultTime: '09:00', defaultOffset: 0, quiet: { on: false } });
  });
});
