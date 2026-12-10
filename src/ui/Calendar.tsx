// Calendar tab: a month with dots (single days) and bars (ranges); tap a day to
// list every note tied to it. "Created" shows notes by the day they were made.
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useMemo, useState } from 'react';
import { db } from '../lib/db';
import { addDays, describeDate, monthGrid, occurrenceStart, occursOn, parseYmd, ymd } from '../shared/dates';
import { folderPath } from '../shared/resolver';
import { plainText } from '../shared/links';
import type { Entry, Folder, Note, NoteDate } from '../shared/types';
import { Icon } from './Icon';
import { NavButton } from './nav';
import { useUi } from './ui';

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
      dated.push({ date: d, note, folder, entry: d.entry_id ? eById.get(d.entry_id) : undefined, versionLabel });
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
          <h3>
            {(() => {
              const { y, m, d } = parseYmd(selected);
              const wd = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(undefined, { weekday: 'long', timeZone: 'UTC' });
              return `${wd}, ${MONTHS[m - 1]} ${d}${y !== parseYmd(today).y ? `, ${y}` : ''}`;
            })()}
          </h3>
          {mode === 'dates' &&
            (list.length === 0 ? (
              <p className="muted small">Nothing on this day. Add a date to a note with a line like <b>@{fmtShort(selected)}</b>.</p>
            ) : (
              <ul className="cal-items">
                {list
                  .sort((a, b) => (a.date.start_time ?? '').localeCompare(b.date.start_time ?? ''))
                  .map((x) => (
                    <li key={x.date.id}>
                      <button className="cal-item" onClick={() => open(x.note, x.date.version_id)}>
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
                      </button>
                    </li>
                  ))}
              </ul>
            ))}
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
