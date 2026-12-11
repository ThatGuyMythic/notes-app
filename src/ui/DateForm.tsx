// A plain form for a date or reminder: day, time, last day, repeat, how it ends and
// a reminder. It builds the same text a typed "@..." line would ("12/25/2026 3pm
// yearly remind 30m"), so the form and typing always agree on what a date means.
import { useState } from 'react';
import { createPortal } from 'react-dom';
import { deleteDate, sendMessage, toast, updateDate } from '../lib/app';
import { describeDate, fmtTime, parseDateText, parseYmd, resolveDate, ruleOf, type DateValue } from '../shared/dates';
import { folderPath } from '../shared/resolver';
import type { NoteDate } from '../shared/types';
import { localToday } from './Calendar';
import { useMyFolders, usePrefs } from './hooks';
import { Sheet, useUi } from './ui';

export interface DateFormState {
  day: string; // YYYY-MM-DD
  time: string; // HH:MM or ''
  endTime: string;
  lastDay: string; // for a stretch of days; '' = one day
  repeat: string; // '' | daily | weekdays | weekends | weekly | monthly | yearly
  ends: 'never' | 'times' | 'days' | 'until';
  endN: string;
  endDate: string;
  remind: boolean;
  offset: string; // '' = default from Settings, else minutes
}

export const REPEAT_CHOICES: [string, string][] = [
  ['', "Doesn't repeat"], ['daily', 'Every day'], ['weekdays', 'Weekdays (Mon–Fri)'], ['weekends', 'Weekends'],
  ['weekly', 'Every week'], ['monthly', 'Every month'], ['yearly', 'Every year'],
];
const OFFSETS: [string, string][] = [
  ['', 'Default (Settings)'], ['0', 'At the time'], ['10', '10 minutes before'], ['30', '30 minutes before'],
  ['60', '1 hour before'], ['1440', '1 day before'], ['10080', '1 week before'],
];

export const blankForm = (day: string): DateFormState => ({
  day, time: '', endTime: '', lastDay: '', repeat: '', ends: 'never', endN: '5', endDate: '', remind: false, offset: '',
});

export function formFromDate(d: NoteDate): DateFormState {
  const rule = ruleOf(d);
  return {
    day: d.start_date,
    time: d.start_time?.slice(0, 5) ?? '',
    endTime: d.end_time?.slice(0, 5) ?? '',
    lastDay: d.end_date ?? '',
    repeat: rule ?? '',
    ends: d.repeat_until ? 'until' : 'never',
    endN: '5',
    endDate: d.repeat_until ?? '',
    remind: d.reminder,
    offset: d.reminder_offset === null || d.reminder_offset === undefined ? '' : String(d.reminder_offset),
  };
}

const mdy = (iso: string) => {
  const { y, m, d } = parseYmd(iso);
  return `${m}/${d}/${y}`;
};

/** The same words a typed date line would use. */
export function formText(f: DateFormState): string {
  const parts: string[] = [];
  parts.push(f.lastDay && f.lastDay !== f.day && !(f.repeat && f.repeat !== 'yearly') ? `${mdy(f.day)}-${mdy(f.lastDay)}` : mdy(f.day));
  if (f.time) parts.push(f.endTime && f.endTime > f.time ? `${fmtTime(f.time)}-${fmtTime(f.endTime)}` : fmtTime(f.time));
  if (f.repeat) parts.push(f.repeat);
  if (f.repeat && f.ends === 'times' && /^\d{1,3}$/.test(f.endN)) parts.push(`${f.endN} times`);
  if (f.repeat && f.ends === 'days' && /^\d{1,3}$/.test(f.endN)) parts.push(`for ${f.endN} days`);
  if (f.repeat && f.ends === 'until' && f.endDate) parts.push(`until ${mdy(f.endDate)}`);
  if (f.remind) parts.push(f.offset ? `remind ${f.offset}m` : 'remind');
  return parts.join(' ');
}

export function formValue(f: DateFormState): DateValue | { error: string } {
  if (!f.day) return { error: 'Pick a day.' };
  const spec = parseDateText(formText(f));
  if ('error' in spec) return spec;
  return resolveDate(spec, localToday());
}

export function DateFields({ f, set }: { f: DateFormState; set: (f: DateFormState) => void }) {
  const v = formValue(f);
  const repeating = !!f.repeat;
  return (
    <div className="date-form">
      <div className="df-row">
        <label>Day <input className="field-sm" type="date" value={f.day} onChange={(e) => set({ ...f, day: e.target.value })} /></label>
        {(!repeating || f.repeat === 'yearly') && (
          <label>Last day <input className="field-sm" type="date" value={f.lastDay} min={f.day} onChange={(e) => set({ ...f, lastDay: e.target.value })} /></label>
        )}
      </div>
      <div className="df-row">
        <label>Time <input className="field-sm" type="time" value={f.time} onChange={(e) => set({ ...f, time: e.target.value })} /></label>
        {f.time && <label>until <input className="field-sm" type="time" value={f.endTime} onChange={(e) => set({ ...f, endTime: e.target.value })} /></label>}
        {f.time && <button type="button" className="link-btn" onClick={() => set({ ...f, time: '', endTime: '' })}>All day</button>}
      </div>
      <div className="df-row">
        <label>
          Repeat
          <select className="field-sm" value={f.repeat} onChange={(e) => set({ ...f, repeat: e.target.value })}>
            {REPEAT_CHOICES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
      </div>
      {repeating && (
        <div className="df-row">
          <label>
            Ends
            <select className="field-sm" value={f.ends} onChange={(e) => set({ ...f, ends: e.target.value as DateFormState['ends'] })}>
              <option value="never">Never</option>
              <option value="times">After a number of times</option>
              <option value="days">After a number of days</option>
              <option value="until">On a day</option>
            </select>
          </label>
          {(f.ends === 'times' || f.ends === 'days') && (
            <label><input className="field-sm num" type="number" inputMode="numeric" min={1} max={999} value={f.endN} onChange={(e) => set({ ...f, endN: e.target.value })} /> {f.ends}</label>
          )}
          {f.ends === 'until' && <label>Last day <input className="field-sm" type="date" value={f.endDate} min={f.day} onChange={(e) => set({ ...f, endDate: e.target.value })} /></label>}
        </div>
      )}
      <div className="df-row">
        <label><input type="checkbox" checked={f.remind} onChange={(e) => set({ ...f, remind: e.target.checked })} /> Remind me</label>
        {f.remind && (
          <select className="field-sm" aria-label="When to remind" value={f.offset} onChange={(e) => set({ ...f, offset: e.target.value })}>
            {OFFSETS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        )}
      </div>
      <p className={`box-status ${'error' in v ? 'bad' : 'ok'}`}>{'error' in v ? v.error : describeDate(v, localToday())}</p>
    </div>
  );
}

/** Opens above everything (the tab bar included), like every other menu. */
export function onTop(node: React.ReactNode) {
  return createPortal(node, document.querySelector('.app') ?? document.body);
}

export function EditDateSheet({ date, onClose }: { date: NoteDate; onClose: () => void }) {
  const ui = useUi();
  const [f, setF] = useState(() => formFromDate(date));
  const [busy, setBusy] = useState(false);
  const v = formValue(f);
  return onTop(
    <Sheet title="Edit event" onClose={onClose}>
      <DateFields f={f} set={setF} />
      <div className="row-buttons">
        <button
          className="btn danger-text"
          onClick={async () => {
            if (!(await ui.confirm('Remove this date? The message stays in its note.', 'Remove'))) return;
            await deleteDate(date.id);
            onClose();
            toast('Date removed.');
          }}
        >
          Remove
        </button>
        <span style={{ flex: 1 }} />
        <button className="btn" onClick={onClose}>Cancel</button>
        <button
          className="btn primary"
          disabled={'error' in v || busy}
          onClick={async () => {
            if ('error' in v) return;
            setBusy(true);
            await updateDate(date.id, v);
            onClose();
            toast('Saved.');
          }}
        >
          Save
        </button>
      </div>
    </Sheet>,
  );
}

/** New event from the Calendar: what, which folder, and when. */
export function NewEventSheet({ day, onClose }: { day: string; onClose: () => void }) {
  const prefs = usePrefs();
  const folders = useMyFolders() ?? [];
  const main = folders.find((x) => x.is_main);
  const [folderId, setFolderId] = useState<string>(prefs.autoOpenFolderId ?? '');
  const [what, setWhat] = useState('');
  const [f, setF] = useState(() => ({ ...blankForm(day), remind: true }));
  const [busy, setBusy] = useState(false);
  const v = formValue(f);
  const target = folders.find((x) => x.id === folderId) ?? main;
  const save = async () => {
    if ('error' in v || !what.trim() || !target) return;
    setBusy(true);
    const plan = await sendMessage(`@${formText(f)}\n${what.trim()}`, { mode: 'folder', folderId: target.id, side: 'right' }, { thread: 'calendar', displayedNoteId: null });
    setBusy(false);
    if (!plan.ok) return toast(plan.reply ?? "Couldn't save that.");
    onClose();
    toast(`Added to ${target.name}.`);
  };
  return onTop(
    <Sheet title="New event" onClose={onClose}>
      <input className="field" autoFocus placeholder="What is it? (e.g. Dentist)" value={what} enterKeyHint="done" onChange={(e) => setWhat(e.target.value)} />
      <label className="setting-label">Save in
        <select className="field" value={folderId} onChange={(e) => setFolderId(e.target.value)}>
          <option value="">{main?.name ?? 'main'} (home)</option>
          {folders.filter((x) => !x.is_main).map((x) => ({ x, p: folderPath(x.id, folders).join(' › ') })).sort((a, b) => a.p.localeCompare(b.p)).map(({ x, p }) => (
            <option key={x.id} value={x.id}>{p}</option>
          ))}
        </select>
      </label>
      <DateFields f={f} set={setF} />
      <div className="row-buttons">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={'error' in v || !what.trim() || busy} onClick={save}>Add</button>
      </div>
    </Sheet>,
  );
}

