// Calendar tab: a month with dots (single days) and bars (ranges); tap a day to
// list every note tied to it. "Created" shows notes by the day they were made.
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { addDateToDays, toast, vault } from '../lib/app';
import { db } from '../lib/db';
import { addDays, describeDate, monthGrid, occurrenceStart, occursOn, parseYmd, ymd } from '../shared/dates';
import { folderPath } from '../shared/resolver';
import { plainText } from '../shared/links';
import type { Entry, Folder, Note, NoteDate } from '../shared/types';
import { Icon } from './Icon';
import { NavButton } from './nav';
import { useHold } from './hooks';
import { Sheet, useUi } from './ui';
import { EditDateSheet, NewEventSheet } from './DateForm';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const WEEK = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

export const localToday = () => {
  const d = new Date();
  return ymd(d.getFullYear(), d.getMonth() + 1, d.getDate());
};
const localDay = (iso: string) => {
  const d = new Date(iso);
  return ymd(d.getFullYear(), d.getMonth() + 1, d.getDate());
};

interface Dated {
  date: NoteDate;
  note: Note;
  folder: Folder;
  entry?: Entry;
  versionLabel: string | null;
}

export function CalendarScreen({ day: openDay }: { day?: string }) {
  const ui = useUi();
  const today = localToday();
  const [selected, setSelected] = useState(openDay ?? today);
  const [month, setMonth] = useState(() => {
    const { y, m } = parseYmd(openDay ?? today);
    return { y, m };
  });
  const [mode, setMode] = useState<'dates' | 'created'>('dates');
  const [copying, setCopying] = useState<NoteDate | null>(null);
  const [editing, setEditing] = useState<NoteDate | null>(null);
  const [adding, setAdding] = useState(false);
  useEffect(() => {
    if (openDay) {
      setSelected(openDay);
      const { y, m } = parseYmd(openDay);
      setMonth({ y, m });
    }
  }, [openDay]);

  const data = useLiveQuery(async () => {
    const [dates, versions, notes, folders] = await Promise.all([
      db.note_dates.toArray(),
      db.note_versions.toArray(),
      db.notes.toArray(),
      db.folders.toArray(),
    ]);
    const entries = await db.entries.bulkGet(dates.map((d) => d.entry_id ?? ''));
    const vById = new Map(versions.map((v) => [v.id, v]));
    const nById = new Map(notes.map((n) => [n.id, n]));
    const fById = new Map(folders.map((f) => [f.id, f]));
    const eById = new Map(entries.filter(Boolean).map((e) => [e!.id, e!]));
    const perNote = new Map<string, typeof versions>();
    for (const v of versions) perNote.set(v.note_id, [...(perNote.get(v.note_id) ?? []), v]);
    const dated: Dated[] = [];
    for (const d of dates) {
      const v = vById.get(d.version_id);
      const note = v && nById.get(v.note_id);
      const folder = note && fById.get(note.folder_id);
      if (!v || !note || !folder) continue;
      const all = (perNote.get(note.id) ?? []).sort((a, b) => a.version_number - b.version_number);
      const versionLabel = all.length > 1 ? `v${all.findIndex((x) => x.id === v.id) + 1}` : null;
      let entry = d.entry_id ? eById.get(d.entry_id) : undefined;
      // a locked note's text: shown only once it's been opened with the PIN
      if (entry && note.locked) entry = { ...entry, body: vault.peek(entry.body) ?? '🔒 Locked' };
      dated.push({ date: d, note, folder, entry, versionLabel });
    }
    return { dated, notes, folders };
  }, []);

  const grid = useMemo(() => monthGrid(month.y, month.m), [month]);
  const folders = data?.folders ?? [];

  // per day: what's on it
  const byDay = useMemo(() => {
    const out = new Map<string, Dated[]>();
    for (const day of grid) out.set(day, []);
    for (const x of data?.dated ?? []) for (const day of grid) if (occursOn(x.date, day)) out.get(day)!.push(x);
    return out;
  }, [grid, data]);
  const createdByDay = useMemo(() => {
    const out = new Map<string, Note[]>();
    for (const n of data?.notes ?? []) {
      if (n.is_central) continue;
      const d = localDay(n.created_at);
      out.set(d, [...(out.get(d) ?? []), n]);
    }
    return out;
  }, [data]);

  const step = (n: number) => {
    const t = month.m - 1 + n;
    setMonth({ y: month.y + Math.floor(t / 12), m: (((t % 12) + 12) % 12) + 1 });
  };
  const goToday = () => {
    setSelected(today);
    const { y, m } = parseYmd(today);
    setMonth({ y, m });
  };

  const list = mode === 'dates' ? byDay.get(selected) ?? listFor(selected, data?.dated ?? []) : [];
  const created = mode === 'created' ? createdByDay.get(selected) ?? [] : [];
  const pathOf = (f: Folder) => folderPath(f.id, folders).join(' › ');
  const open = (note: Note, versionId?: string) =>
    note.is_central ? ui.push({ name: 'folder', id: note.folder_id, mode: 'chat' }) : ui.push({ name: 'note', id: note.id, version: versionId });

  return (
    <div className="screen calendar-screen">
      <header className="top">
        <h1>Calendar</h1>
        <div className="seg" role="tablist">
          <button role="tab" aria-selected={mode === 'dates'} className={mode === 'dates' ? 'on' : ''} onClick={() => setMode('dates')}>Dates</button>
          <button role="tab" aria-selected={mode === 'created'} className={mode === 'created' ? 'on' : ''} onClick={() => setMode('created')}>Created</button>
        </div>
        <NavButton />
      </header>
      <div className="cal-body">
        <div className="cal-month">
          <div className="cal-nav">
            <button className="ver-arrow" aria-label="Previous month" onClick={() => step(-1)}><Icon name="back" size={18} /></button>
            <h2>{MONTHS[month.m - 1]} {month.y}</h2>
            <button className="ver-arrow flip-x" aria-label="Next month" onClick={() => step(1)}><Icon name="back" size={18} /></button>
            <button className="btn small" onClick={goToday}>Today</button>
          </div>
          <div className="cal-grid">
            {WEEK.map((w, i) => <div key={i} className="cal-wd">{w}</div>)}
            {grid.map((day) => {
              const { m, d } = parseYmd(day);
              const items = byDay.get(day) ?? [];
              const singles = items.filter((x) => !x.date.end_date);
              const ranges = items.filter((x) => x.date.end_date).slice(0, 3);
              const madeCount = createdByDay.get(day)?.length ?? 0;
              return (
                <button
                  key={day}
                  className={`cal-day${m !== month.m ? ' other' : ''}${day === today ? ' today' : ''}${day === selected ? ' sel' : ''}`}
                  onClick={() => setSelected(day)}
                  aria-label={`${MONTHS[m - 1]} ${d}${items.length ? `, ${items.length} dated` : ''}`}
                >
                  <span className="cal-num">{d}</span>
                  {mode === 'dates' ? (
                    <>
                      <span className="cal-bars">
                        {ranges.map((x) => {
                          const s = occurrenceStart(x.date, day)!;
                          const first = day === s;
                          const endOcc = x.date.repeats_yearly ? null : x.date.end_date;
                          const last = endOcc ? day === endOcc : !occursOn(x.date, addDays(day, 1));
                          return (
                            <span
                              key={x.date.id}
                              className={`cal-bar${first ? ' first' : ''}${last ? ' last' : ''}`}
                              style={{ background: x.folder.color }}
                            />
                          );
                        })}
                      </span>
                      <span className="cal-dots">
                        {singles.slice(0, 4).map((x) => (
                          <span key={x.date.id} className="cal-dot" style={{ background: x.folder.color }} />
                        ))}
                      </span>
                    </>
                  ) : (
                    madeCount > 0 && <span className="cal-dots"><span className="cal-dot made" /></span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
        <div className="cal-list">
          <div className="cal-day-head">
            <h3>
              {(() => {
                const { y, m, d } = parseYmd(selected);
                const wd = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, { weekday: 'long', timeZone: 'UTC' });
                return `${wd}, ${MONTHS[m - 1]} ${d}${y !== parseYmd(today).y ? `, ${y}` : ''}`;
              })()}
            </h3>
            <button className="btn small primary" data-tour="new-event" onClick={() => setAdding(true)}>+ New event</button>
          </div>
          {mode === 'dates' &&
            (list.length === 0 ? (
              <p className="muted small">Nothing on this day. Tap <b>+ New event</b> to add one. Hold an event to edit it or put it on other days.</p>
            ) : (
              <ul className="cal-items">
                {list
                  .sort((a, b) => (a.date.start_time ?? '').localeCompare(b.date.start_time ?? ''))
                  .map((x) => (
                    <li key={x.date.id}>
                      <CalItem
                        onTap={() => open(x.note, x.date.version_id)}
                        onHold={() =>
                          ui.actions(describeDate(x.date, today), [
                            { label: 'Open', run: () => open(x.note, x.date.version_id) },
                            { label: 'Edit', hint: 'Day, time, repeat, reminder', run: () => setEditing(x.date) },
                            { label: 'Add to other dates', hint: 'Pick as many days as you want', run: () => setCopying(x.date) },
                          ])
                        }
                      >
                        <span className="cal-swatch" style={{ background: x.folder.color }} />
                        <span className="cal-item-main">
                          <span className="cal-item-title">
                            {x.note.is_central ? `${x.folder.name} (chat)` : x.note.title}
                            {x.versionLabel && <span className="muted"> · {x.versionLabel}</span>}
                          </span>
                          <span className="cal-item-when">
                            {x.date.reminder && <Icon name="bell" size={12} />} {describeDate(x.date, today)}
                          </span>
                          {x.entry && plainText(x.entry.body, false) && <span className="cal-item-text">{plainText(x.entry.body, false)}</span>}
                          <span className="cal-item-path">{pathOf(x.folder)}</span>
                        </span>
                      </CalItem>
                    </li>
                  ))}
              </ul>
            ))}
          {editing && <EditDateSheet key={editing.id} date={editing} onClose={() => setEditing(null)} />}
          {adding && <NewEventSheet day={selected} onClose={() => setAdding(false)} />}
          {copying && createPortal(
            <DaysPicker
              date={copying}
              today={today}
              onClose={() => setCopying(null)}
              onDone={async (days) => {
                const n = await addDateToDays(copying.id, days);
                setCopying(null);
                toast(`Added to ${n} more day${n === 1 ? '' : 's'}.`);
              }}
            />,
            // above the tab bar, like every other menu
            document.querySelector('.app') ?? document.body,
          )}
          {mode === 'created' &&
            (created.length === 0 ? (
              <p className="muted small">No notes were made on this day.</p>
            ) : (
              <ul className="cal-items">
                {created.map((n) => {
                  const f = folders.find((x) => x.id === n.folder_id);
                  return (
                    <li key={n.id}>
                      <button className="cal-item" onClick={() => open(n)}>
                        <span className="cal-swatch" style={{ background: f?.color }} />
                        <span className="cal-item-main">
                          <span className="cal-item-title">{n.title}</span>
                          <span className="cal-item-path">{f ? pathOf(f) : ''}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            ))}
        </div>
      </div>
    </div>
  );
}

function listFor(day: string, all: Dated[]) {
  return all.filter((x) => occursOn(x.date, day));
}

function fmtShort(day: string) {
  const { m, d } = parseYmd(day);
  return `${m}/${d}`;
}

function CalItem({ onTap, onHold, children }: { onTap: () => void; onHold: () => void; children: React.ReactNode }) {
  const hold = useHold(onHold, onTap, { mouseHold: false });
  return (
    <button className="cal-item" {...hold}>
      {children}
    </button>
  );
}

/** Tap any number of days (any month) to put the same date on them too. */
function DaysPicker({ date, today, onClose, onDone }: { date: NoteDate; today: string; onClose: () => void; onDone: (days: string[]) => void }) {
  const [month, setMonth] = useState(() => {
    const { y, m } = parseYmd(date.start_date);
    return { y, m };
  });
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const step = (n: number) =>
    setMonth(({ y, m }) => {
      const t = m - 1 + n;
      return { y: y + Math.floor(t / 12), m: ((t % 12) + 12) % 12 + 1 };
    });
  const toggle = (day: string) =>
    setChosen((c) => {
      const next = new Set(c);
      if (next.has(day)) next.delete(day);
      else next.add(day);
      return next;
    });
  const list = [...chosen].sort();

  // Hold a day and slide (or click and drag) to pick every day in between, like
  // picking photos in a gallery. Starting on a picked day un-picks the run instead.
  const grid = useRef<HTMLDivElement>(null);
  const sweep = useRef<{ start: string; add: boolean; base: Set<string>; active: boolean; x: number; y: number; timer?: ReturnType<typeof setTimeout>; last?: string } | null>(null);
  const swept = useRef(0);
  const dayAt = (x: number, y: number) => (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>('[data-day]')?.dataset.day;
  const applySweep = (to: string) => {
    const sw = sweep.current;
    if (!sw || sw.last === to) return;
    sw.last = to;
    const [a, b] = sw.start < to ? [sw.start, to] : [to, sw.start];
    const next = new Set(sw.base);
    for (let d = a; d <= b; d = addDays(d, 1)) {
      if (occursOn(date, d)) continue;
      if (sw.add) next.add(d);
      else next.delete(d);
    }
    setChosen(next);
  };
  useEffect(() => {
    const el = grid.current;
    if (!el) return;
    // while sweeping with a finger, the sheet mustn't scroll
    const stop = (e: TouchEvent) => sweep.current?.active && e.cancelable && e.preventDefault();
    el.addEventListener('touchmove', stop, { passive: false });
    return () => el.removeEventListener('touchmove', stop);
  }, []);
  const onDown = (e: React.PointerEvent, day: string) => {
    if (e.button !== 0 || occursOn(date, day)) return;
    const sw = { start: day, add: !chosen.has(day), base: new Set(chosen), active: false, x: e.clientX, y: e.clientY } as NonNullable<typeof sweep.current>;
    sweep.current = sw;
    if (e.pointerType !== 'mouse') {
      sw.timer = setTimeout(() => {
        sw.active = true;
        navigator.vibrate?.(10);
        applySweep(day);
      }, 260);
    }
  };
  const onMove = (e: React.PointerEvent) => {
    const sw = sweep.current;
    if (!sw) return;
    if (!sw.active) {
      const far = Math.hypot(e.clientX - sw.x, e.clientY - sw.y) > 8;
      if (e.pointerType === 'mouse') {
        const d = dayAt(e.clientX, e.clientY);
        if (d && d !== sw.start) {
          sw.active = true;
          applySweep(d);
        }
      } else if (far) {
        clearTimeout(sw.timer);
        sweep.current = null; // a scroll
      }
      return;
    }
    const d = dayAt(e.clientX, e.clientY);
    if (d) applySweep(d);
  };
  const onUp = () => {
    const sw = sweep.current;
    sweep.current = null;
    if (!sw) return;
    clearTimeout(sw.timer);
    if (sw.active) swept.current = Date.now();
  };
  return (
    <Sheet title="Add to other dates" onClose={onClose}>
      <p className="muted small">
        {describeDate(date, today)} — tap every day it should also be on, or hold a day and slide to pick a run of days.{date.repeat || date.repeats_yearly ? ' The copies happen once each (they don’t repeat).' : ''}
      </p>
      <div className="cal-nav picker-head">
        <button className="ver-arrow" aria-label="Previous month" onClick={() => step(-1)}><Icon name="back" size={18} /></button>
        <b>{MONTHS[month.m - 1]} {month.y}</b>
        <button className="ver-arrow flip-x" aria-label="Next month" onClick={() => step(1)}><Icon name="back" size={18} /></button>
      </div>
      <div className="cal-grid picker-grid" ref={grid} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp} onPointerLeave={(e) => e.pointerType === 'mouse' && onUp()}>
        {WEEK.map((w, i) => <span key={i} className="cal-wd">{w}</span>)}
        {monthGrid(month.y, month.m).map((day) => {
          const { m, d } = parseYmd(day);
          const original = occursOn(date, day);
          return (
            <button
              key={day}
              className={`pick-day${m !== month.m ? ' other' : ''}${chosen.has(day) ? ' on' : ''}${original ? ' orig' : ''}${day === today ? ' today' : ''}`}
              aria-pressed={chosen.has(day)}
              aria-label={`${MONTHS[m - 1]} ${d}${original ? ', already on this day' : ''}`}
              disabled={original}
              data-day={day}
              onPointerDown={(e) => onDown(e, day)}
              onClick={() => Date.now() - swept.current > 400 && toggle(day)}
            >
              {d}
            </button>
          );
        })}
      </div>
      <p className="muted small picker-chosen">{list.length ? list.map((d) => fmtShort(d)).join(', ') : 'No days picked yet.'}</p>
      <div className="row-buttons">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={!list.length} onClick={() => onDone(list)}>
          {list.length ? `Add to ${list.length} day${list.length === 1 ? '' : 's'}` : 'Add'}
        </button>
      </div>
    </Sheet>
  );
}
