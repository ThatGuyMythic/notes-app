import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { onCapture } from '../lib/capture';
import { db } from '../lib/db';
import { describeDate, fmtTime, parseDateText, parseYmd, resolveDate, type DateValue } from '../shared/dates';
import type { LinkDraft } from '../shared/links';
import { folderPath } from '../shared/resolver';
import type { Folder, Note, Side } from '../shared/types';
import { localToday } from './Calendar';
import { createFolder, createNote, createWhiteboard, toast } from '../lib/app';
import { useUi } from './ui';
import { formatBytes, mediaType } from '../lib/media/plan';
import { Icon } from './Icon';

type Box =
  | { kind: 'folder'; name: string; parentId: string | null; now?: boolean }
  | { kind: 'note'; name: string; folderId: string; now?: boolean }
  | { kind: 'board'; name: string; folderId: string }
  | { kind: 'list'; name: string; line: number; replaceLine: boolean }
  /** "#" typed inside a sentence: link to a folder (made if new) */
  | { kind: 'flink'; name: string; at: number }
  /** "*" typed inside a sentence: link to a note (made if new) */
  | { kind: 'nlink'; name: string; folder: string; at: number }
  /** "@": a date line (at the start of a line) or a date link (inside a sentence) */
  | { kind: 'date'; text: string; at: number; line: boolean; repeat: string; ends: 'never' | 'times' | 'days' | 'until'; endN: string; endDate: string; remind: boolean };

export interface ComposerProps {
  mode: 'home' | 'folder' | 'note';
  label: string;
  /** Shown in the empty text box, e.g. "Add to spec". */
  placeholder?: string;
  folders: Folder[];
  /** Current folder (main at home). */
  folderId: string;
  side: Side;
  /** Absent in shared folders: bubbles go on the author's side there. */
  onFlip?(): void;
  /** A bubble is picked to merge into: no list-name box. */
  merging?: boolean;
  mergeLabel?: string | null;
  onClearMerge?(): void;
  onSend(text: string, files: File[], links: LinkDraft[]): Promise<void>;
  /** Notes, for the note-link box suggestions. */
  notes?: Note[];
  /** Largest single upload in MB. */
  uploadLimitMb: number;
}

interface Picked {
  file: File;
  url: string;
}

const DASH = /^\s*-/;

export function Composer(p: ComposerProps) {
  const [text, setText] = useState('');
  const [box, setBox] = useState<Box | null>(null);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [links, setLinks] = useState<LinkDraft[]>([]);
  const ui = useUi();
  const allNotes = useLiveQuery(() => db.notes.toArray(), []) ?? [];
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  // quick capture (shared from another app, or the Quick note shortcut) lands here
  useEffect(() => {
    if (p.mode !== 'home') return;
    return onCapture((c) => {
      if (c.text) setText((cur) => (cur ? `${cur}\n${c.text}` : c.text));
      if (c.files.length) addFiles(c.files);
      setTimeout(() => ta.current?.focus(), 50);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.mode]);

  function addFiles(list: FileList | File[] | null) {
    if (!list) return;
    const limit = p.uploadLimitMb * 1024 * 1024;
    const ok: Picked[] = [];
    for (const file of Array.from(list)) {
      if (!mediaType(file.type, file.name)) {
        toast(`${file.name} isn't a photo or video.`);
        continue;
      }
      if (file.size > limit) {
        toast(`${file.name} is ${formatBytes(file.size)}, over your ${p.uploadLimitMb} MB limit (Settings → Storage).`);
        continue;
      }
      ok.push({ file, url: URL.createObjectURL(file) });
    }
    setPicked((cur) => [...cur, ...ok].slice(0, 20));
  }
  function removePicked(i: number) {
    setPicked((cur) => {
      URL.revokeObjectURL(cur[i].url);
      return cur.filter((_, j) => j !== i);
    });
  }

  // grow with content, up to a limit
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 180) + 'px';
  }, [text]);

  // caret position to restore right after the next render (no async gap)
  const pendingCaret = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = ta.current;
    if (!el || pendingCaret.current === null) return;
    el.focus();
    el.setSelectionRange(pendingCaret.current, pendingCaret.current);
    pendingCaret.current = null;
  });
  const focusEnd = (value: string) => {
    pendingCaret.current = value.length;
  };

  const folderName = (id: string) => p.folders.find((f) => f.id === id)?.name ?? '';

  function openFolderBox() {
    setBox({ kind: 'folder', name: '', parentId: p.mode === 'home' ? null : p.folderId });
  }
  function openNoteBox() {
    setBox({ kind: 'note', name: '', folderId: p.folderId });
  }
  function openBoardBox() {
    setBox({ kind: 'board', name: '', folderId: p.folderId });
  }
  /** A checklist: asks for its name, then the typing box is ready for the first item. */
  function openChecklist() {
    const lines = text ? text.split('\n') : [];
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    lines.push('-');
    setText(lines.join('\n'));
    setBox({ kind: 'list', name: '', line: lines.length - 1, replaceLine: false });
  }
  /** A date or reminder on its own line (the message you type goes with it). */
  function openDate() {
    const base = text && !text.endsWith('\n') ? `${text}\n` : text;
    setText(base);
    setBox({ kind: 'date', text: '', at: base.length, line: true, repeat: '', ends: 'never', endN: '5', endDate: '', remind: false });
  }
  function openCreate() {
    ui.actions('Create', [
      { label: 'Photo or video', hint: 'From your phone or computer', run: () => fileInput.current?.click() },
      { label: 'Checklist', hint: 'A list you can tick off', run: openChecklist },
      { label: 'Date or reminder', hint: 'Shows on the calendar; can repeat', run: openDate },
      { label: 'Note', hint: 'A page of its own, inside a folder', run: () => setBox({ kind: 'note', name: '', folderId: p.folderId, now: true }) },
      { label: 'Folder', hint: p.mode === 'home' ? 'Keeps notes together' : 'Inside this one', run: () => setBox({ kind: 'folder', name: '', parentId: p.mode === 'home' ? null : p.folderId, now: true }) },
      { label: 'Whiteboard', hint: 'Draw and place sticky notes', run: openBoardBox },
    ]);
  }

  function onChange(value: string) {
    const prev = text;
    // "#" or "*" typed as the very first character opens the box
    if (prev === '' && (value === '#' || value === '*')) {
      value === '#' ? openFolderBox() : openNoteBox();
      return;
    }
    setText(value);
    // links whose text was deleted go away
    setLinks((ls) => ls.filter((l) => value.includes(l.literal)));
    // "#", "*" or "@" typed after a space (or at a line start, for "@") opens a link box
    if (value.length === prev.length + 1) {
      const caret = ta.current?.selectionStart ?? value.length;
      const ch = value[caret - 1];
      const before = caret >= 2 ? value[caret - 2] : '\n';
      const lineStart = before === '\n';
      const afterSpace = before === ' ' || before === '\t';
      const onLine1 = !value.slice(0, caret - 1).includes('\n');
      // at home, line 1 is a name or command ("work #ideas"), so no link boxes there
      const commandLine = p.mode === 'home' && onLine1;
      if (ch === '@' && (lineStart || afterSpace) && !(commandLine && !lineStart)) {
        setBox({ kind: 'date', text: '', at: caret - 1, line: lineStart, repeat: '', ends: 'never', endN: '5', endDate: '', remind: false });
      } else if (ch === '#' && afterSpace && !commandLine) {
        setBox({ kind: 'flink', name: '', at: caret - 1 });
      } else if (ch === '*' && afterSpace && !commandLine) {
        setBox({ kind: 'nlink', name: '', folder: folderName(p.folderId), at: caret - 1 });
      }
    }
    // a "-" typed at the start of a line: ask for the list name (first dash only)
    if (value.length === prev.length + 1) {
      const caret = ta.current?.selectionStart ?? value.length;
      const lines = value.split('\n');
      const li = value.slice(0, caret).split('\n').length - 1;
      if (lines[li] === '-') {
        const contentStart = p.mode === 'home' ? 1 : 0;
        const otherDash = lines.some((l, i) => i !== li && i >= contentStart && DASH.test(l));
        const mergingNow = p.merging || lines[0].trim().startsWith('+');
        if (li >= contentStart && !otherDash && !mergingNow) {
          const prevLine = li - 1 >= contentStart ? lines[li - 1] : undefined;
          const usePrev = prevLine !== undefined && prevLine.trim() !== '' && !DASH.test(prevLine);
          setBox({ kind: 'list', name: usePrev ? prevLine!.trim() : '', line: li, replaceLine: usePrev });
        }
      }
    }
  }

  /** Replaces the typed symbol at `at` with `insert` and puts the caret after it. */
  function putAt(at: number, insert: string) {
    const symbolThere = '#*@'.includes(text[at] ?? '');
    const v = text.slice(0, at) + insert + text.slice(at + (symbolThere ? 1 : 0));
    setText(v);
    pendingCaret.current = at + insert.length;
    return v;
  }

  async function confirmBox() {
    if (!box) return;
    if (box.kind === 'date') {
      const t = dateText(box);
      const spec = parseDateText(t);
      if ('error' in spec) return;
      if (box.line) {
        putAt(box.at, `@${t}`);
      } else {
        const v = resolveDate(spec, localToday());
        if ('error' in v) return;
        const shown = `@${shortDate(v)}`;
        putAt(box.at, `${shown} `);
        setLinks((ls) => [...ls, { kind: 'date', literal: shown, text: t }]);
      }
      setBox(null);
      return;
    }
    if (box.kind === 'flink') {
      const name = box.name.trim();
      if (!name) return;
      const f = p.folders.find((x) => sameName(x.name, name));
      const literal = `#${f?.name ?? name}`;
      putAt(box.at, `${literal} `);
      setLinks((ls) => [...ls, { kind: 'folder', literal, id: f?.id ?? null, name: f?.name ?? name }]);
      setBox(null);
      return;
    }
    if (box.kind === 'nlink') {
      const title = box.name.trim();
      const fname = box.folder.trim();
      if (!title || !fname) return;
      const f = p.folders.find((x) => sameName(x.name, fname));
      const n = f && allNotes.find((x) => x.folder_id === f.id && x.title !== null && sameName(x.title, title));
      const literal = `*${n?.title ?? title}`;
      putAt(box.at, `${literal} `);
      setLinks((ls) => [
        ...ls,
        { kind: 'note', literal, id: n?.id ?? null, title: n?.title ?? title, folderId: f?.id ?? null, folderName: f?.name ?? fname },
      ]);
      setBox(null);
      return;
    }
    const name = box.name.trim();
    if (!name) return;
    if (box.kind === 'board') {
      const r = await createWhiteboard(box.folderId, name);
      if (r.error) return toast(r.error);
      setBox(null);
      ui.push({ name: 'note', id: r.id! });
      return;
    }
    if (box.kind === 'list') {
      const lines = text.split('\n');
      if (box.replaceLine) lines[box.line - 1] = name;
      else lines.splice(box.line, 0, name);
      const dashLine = box.replaceLine ? box.line : box.line + 1;
      if (lines[dashLine] === '-') lines[dashLine] = '- ';
      const v = lines.join('\n');
      setText(v);
      setBox(null);
      focusEnd(v);
      return;
    }
    // from the + menu: made right away (a new note opens, ready to write in)
    if ((box.kind === 'folder' || box.kind === 'note') && box.now) {
      if (box.kind === 'folder') {
        const err = await createFolder(name, box.parentId);
        if (err) return toast(err);
        setBox(null);
        toast(`Made folder “${name}”.`);
      } else {
        const r = await createNote(box.folderId, name);
        if (r.error) return toast(r.error);
        setBox(null);
        ui.push({ name: 'note', id: r.id! });
      }
      return;
    }
    let line1: string;
    if (box.kind === 'folder') {
      line1 = box.parentId ? `${folderName(box.parentId)} #${name}` : `#${name}`;
    } else {
      const here = p.folderId;
      line1 = box.folderId === here ? `*${name}` : `${folderName(box.folderId)} *${name}`;
    }
    const v = `${line1}\n${text}`;
    setText(v);
    setBox(null);
    focusEnd(v);
  }

  async function send() {
    const value = text;
    const files = picked.map((x) => x.file);
    const sentLinks = links.filter((l) => value.includes(l.literal));
    if ((!value.trim() && files.length === 0) || busy) return;
    setBusy(true);
    setText('');
    setLinks([]);
    picked.forEach((x) => URL.revokeObjectURL(x.url));
    setPicked([]);
    try {
      await p.onSend(value, files, sentLinks);
    } finally {
      setBusy(false);
      ta.current?.focus();
    }
  }

  function insertNewline() {
    const el = ta.current;
    const at = el?.selectionStart ?? text.length;
    const end = el?.selectionEnd ?? at;
    const v = text.slice(0, at) + '\n' + text.slice(end);
    pendingCaret.current = at + 1;
    setText(v);
  }

  // what the first line will do, shown in the mode label
  const first = text.split('\n')[0].trim();
  let label = p.label;
  if (/^#|\s#/.test(first)) label = 'Creating a folder';
  else if (/^\*/.test(first) || (p.mode === 'home' && /\s\*/.test(first))) label = 'Creating a note';

  const folderOptions = [...p.folders]
    .map((f) => ({ f, path: folderPath(f.id, p.folders).join(' › ') }))
    .sort((a, b) => a.path.localeCompare(b.path));

  return (
    <div className="composer-wrap">
      {box && box.kind !== 'date' && box.kind !== 'flink' && box.kind !== 'nlink' && <div className="box-backdrop" onClick={() => setBox(null)} />}
      {box && (box.kind === 'date' || box.kind === 'flink' || box.kind === 'nlink') && (
        <LinkBox
          box={box}
          folders={p.folders}
          notes={allNotes}
          folderOptions={folderOptions.map((x) => x.f)}
          onChange={setBox}
          onConfirm={confirmBox}
          onCancel={() => {
            setBox(null);
            ta.current?.focus();
          }}
        />
      )}
      {box && box.kind !== 'date' && box.kind !== 'flink' && box.kind !== 'nlink' && (
        <div className="name-box" role="dialog">
          <div className="name-box-title">
            {box.kind === 'folder' ? 'New folder' : box.kind === 'note' ? 'New note' : box.kind === 'board' ? 'New whiteboard' : 'List name'}
          </div>
          <input
            className="field"
            autoFocus
            placeholder={box.kind === 'folder' ? 'Folder name' : box.kind === 'note' || box.kind === 'board' ? 'Title' : 'e.g. Groceries'}
            value={box.name}
            enterKeyHint="done"
            onChange={(e) => setBox({ ...box, name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                confirmBox();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setBox(null);
                ta.current?.focus();
              }
            }}
          />
          {box.kind === 'folder' && (
            <label className="box-where">
              Inside
              <select value={box.parentId ?? ''} onChange={(e) => setBox({ ...box, parentId: e.target.value || null })}>
                <option value="">Top level</option>
                {folderOptions.map(({ f, path }) => (
                  <option key={f.id} value={f.id}>{path}</option>
                ))}
              </select>
            </label>
          )}
          {(box.kind === 'note' || box.kind === 'board') && (
            <label className="box-where">
              In folder
              <select value={box.folderId} onChange={(e) => setBox({ ...box, folderId: e.target.value })}>
                {folderOptions.map(({ f, path }) => (
                  <option key={f.id} value={f.id}>{path}</option>
                ))}
              </select>
            </label>
          )}
          <div className="row-buttons">
            <button className="btn" onClick={() => setBox(null)}>Cancel</button>
            <button className="btn primary" onClick={confirmBox} disabled={!box.name.trim()}>OK</button>
          </div>
        </div>
      )}

      {links.length > 0 && (
        <div className="link-drafts" aria-label="Links in this message">
          {links.map((l, i) => (
            <span key={i} className={`link-draft ${l.kind}`}>
              {l.kind === 'date' ? <Icon name="calendar" size={13} /> : l.id ? <span className="ok" title="Exists">✓</span> : <span className="new" title="Will be created">+</span>}
              {l.literal}
              {l.kind === 'note' && <span className="muted"> in {l.folderName}</span>}
              <button aria-label={`Unlink ${l.literal}`} onClick={() => setLinks((ls) => ls.filter((_, j) => j !== i))}>×</button>
            </span>
          ))}
        </div>
      )}
      <div className="composer-tools">
        {p.mode !== 'home' && (
          <button className="chip-btn home-chip" onClick={() => ui.reset({ name: 'home' })} aria-label="Home chat">
            <Icon name="home" /> Home
          </button>
        )}
      </div>
      <div className={`mode-label${label !== p.label || p.mergeLabel ? ' special' : ''}`}>
        <span>{label}</span>
        {p.mergeLabel && (
          <span className="merge-chip">
            Next message goes into {p.mergeLabel}
            <button aria-label="Stop merging" onClick={p.onClearMerge}>×</button>
          </span>
        )}
      </div>
      {picked.length > 0 && (
        <div className="picked">
          {picked.map((x, i) => (
            <div key={x.url} className="picked-item">
              {x.file.type.startsWith('video/') ? <video src={x.url} muted playsInline /> : <img src={x.url} alt="" />}
              <button aria-label={`Remove ${x.file.name}`} onClick={() => removePicked(i)}>×</button>
            </div>
          ))}
        </div>
      )}
      <div className="composer" data-tour="composer">
        <input
          ref={fileInput}
          type="file"
          accept="image/*,video/*"
          multiple
          hidden
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = '';
          }}
        />
        <button className="icon-btn attach create-btn" data-tour="create" aria-label="Create" title="Create: folder, note, checklist, date, whiteboard, photo" onClick={openCreate} onMouseDown={(e) => e.preventDefault()}>
          <Icon name="plus" />
        </button>
        <textarea
          ref={ta}
          rows={1}
          value={text}
          placeholder={picked.length ? 'Add a caption…' : p.mode === 'home' ? 'Write anything…' : p.placeholder ?? 'Message'}
          onPaste={(e) => {
            if (e.clipboardData.files.length) {
              e.preventDefault();
              addFiles(e.clipboardData.files);
            }
          }}
          enterKeyHint="send"
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
        />
        <button className="icon-btn" aria-label="New line" title="New line" onClick={insertNewline} onMouseDown={(e) => e.preventDefault()}>
          <Icon name="newline" />
        </button>
        {p.onFlip && (
          <button
            className={`icon-btn flip ${p.side}`}
            aria-label={`Next bubble on the ${p.side}. Tap to flip.`}
            title={`Next bubble: ${p.side}`}
            onClick={p.onFlip}
            onMouseDown={(e) => e.preventDefault()}
          >
            <Icon name="flip" />
          </button>
        )}
        <button className="send-btn" aria-label="Send" disabled={(!text.trim() && picked.length === 0) || busy} onClick={send} onMouseDown={(e) => e.preventDefault()}>
          <Icon name="send" />
        </button>
      </div>
    </div>
  );
}

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Dec 25", "Dec 25 3pm", "Dec 20–27" for a date link's text. */
function shortDate(v: DateValue) {
  const a = parseYmd(v.start_date);
  let s = `${MON[a.m - 1]} ${a.d}`;
  if (v.end_date) {
    const b = parseYmd(v.end_date);
    s += b.m === a.m ? `–${b.d}` : `–${MON[b.m - 1]} ${b.d}`;
  }
  if (v.start_time) s += ` ${fmtTime(v.start_time)}`;
  return s;
}

type DateBox = Extract<Box, { kind: 'date' }>;
const dateText = (b: DateBox) => {
  let ends = '';
  if (b.repeat && b.ends === 'times' && /^\d{1,3}$/.test(b.endN.trim())) ends = `${b.endN.trim()} times`;
  if (b.repeat && b.ends === 'days' && /^\d{1,3}$/.test(b.endN.trim())) ends = `for ${b.endN.trim()} days`;
  if (b.repeat && b.ends === 'until' && b.endDate) {
    const { y, m, d } = parseYmd(b.endDate);
    ends = `until ${m}/${d}/${y}`;
  }
  return [b.text.trim(), b.repeat, ends, b.remind ? 'remind' : ''].filter(Boolean).join(' ');
};
const REPEAT_OPTIONS: [string, string][] = [
  ['', "Doesn't repeat"], ['daily', 'Every day'], ['weekdays', 'Weekdays (Mon–Fri)'], ['weekends', 'Weekends'],
  ['weekly', 'Every week'], ['monthly', 'Every month'], ['yearly', 'Every year'],
];

/** The small box for "#", "*" (inside a sentence) and "@". */
function LinkBox({
  box, folders, notes, folderOptions, onChange, onConfirm, onCancel,
}: {
  box: Extract<Box, { kind: 'date' | 'flink' | 'nlink' }>;
  folders: Folder[];
  notes: Note[];
  folderOptions: Folder[];
  onChange(b: Box): void;
  onConfirm(): void;
  onCancel(): void;
}) {
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      onConfirm();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    }
  };
  let title = '';
  let status: { ok: boolean; text: string } | null = null;
  let body: React.ReactNode = null;
  if (box.kind === 'date') {
    title = box.line ? 'Add a date' : 'Link a date';
    const t = dateText(box);
    const spec = box.text.trim() ? parseDateText(t) : null;
    const v = spec && !('error' in spec) ? resolveDate(spec, localToday()) : spec;
    status = !box.text.trim() ? null : v && 'error' in v ? { ok: false, text: v.error } : v ? { ok: true, text: describeDate(v as DateValue, localToday()) } : null;
    const pickDay = (iso: string) => {
      if (!iso) return;
      const { y, m, d } = parseYmd(iso);
      const time = /\b\d{1,2}(:\d{2})?\s?(am|pm)\b|\b\d{1,2}:\d{2}\b/i.exec(box.text)?.[0];
      onChange({ ...box, text: `${m}/${d}/${y}${time ? ` ${time}` : ''}` });
    };
    const pickTime = (hhmm: string) => {
      if (!hhmm) return;
      const withoutTime = box.text.replace(/\s*\b\d{1,2}(:\d{2})?\s?(am|pm)\b|\s*\b\d{1,2}:\d{2}\b/gi, '').trim();
      onChange({ ...box, text: `${withoutTime || 'today'} ${fmtTime(hhmm)}` });
    };
    body = (
      <>
        <input
          className="field"
          autoFocus
          placeholder="e.g. dec 25 3pm, 12/20-12/27, fri"
          value={box.text}
          enterKeyHint="done"
          onChange={(e) => onChange({ ...box, text: e.target.value })}
          onKeyDown={keys}
        />
        <div className="date-pickers">
          <label>Day <input type="date" onChange={(e) => pickDay(e.target.value)} /></label>
          <label>Time <input type="time" onChange={(e) => pickTime(e.target.value)} /></label>
        </div>
        {(
          <div className="date-flags">
            <label>
              Repeat
              <select className="field-sm" value={box.repeat} onChange={(e) => onChange({ ...box, repeat: e.target.value })}>
                {REPEAT_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            </label>
            <label><input type="checkbox" checked={box.remind} onChange={(e) => onChange({ ...box, remind: e.target.checked })} /> Remind me</label>
          </div>
        )}
        {box.repeat && (
          <div className="date-flags">
            <label>
              Ends
              <select className="field-sm" value={box.ends} onChange={(e) => onChange({ ...box, ends: e.target.value as DateBox['ends'] })}>
                <option value="never">Never</option>
                <option value="times">After a number of times</option>
                <option value="days">After a number of days</option>
                <option value="until">On a day</option>
              </select>
            </label>
            {(box.ends === 'times' || box.ends === 'days') && (
              <label>
                <input className="field-sm num" type="number" inputMode="numeric" min={1} max={999} value={box.endN} onChange={(e) => onChange({ ...box, endN: e.target.value })} /> {box.ends}
              </label>
            )}
            {box.ends === 'until' && (
              <label>
                Last day <input className="field-sm" type="date" value={box.endDate} onChange={(e) => onChange({ ...box, endDate: e.target.value })} />
              </label>
            )}
          </div>
        )}
      </>
    );
  } else if (box.kind === 'flink') {
    title = 'Link a folder';
    const f = box.name.trim() && folders.find((x) => sameName(x.name, box.name));
    status = box.name.trim() ? (f ? { ok: true, text: `✓ ${f.name} exists` } : { ok: true, text: `+ “${box.name.trim()}” will be created when you send` }) : null;
    const sugg = folders.filter((x) => box.name.trim() && x.name.toLowerCase().includes(box.name.trim().toLowerCase()) && !sameName(x.name, box.name)).slice(0, 5);
    body = (
      <>
        <input className="field" autoFocus placeholder="Folder name" value={box.name} enterKeyHint="done" onChange={(e) => onChange({ ...box, name: e.target.value })} onKeyDown={keys} />
        {sugg.length > 0 && (
          <div className="sugg">{sugg.map((x) => <button key={x.id} onClick={() => onChange({ ...box, name: x.name })}>{x.name}</button>)}</div>
        )}
      </>
    );
  } else {
    title = 'Link a note';
    const f = box.folder.trim() ? folders.find((x) => sameName(x.name, box.folder)) : undefined;
    const n = f && box.name.trim() ? notes.find((x) => x.folder_id === f.id && x.title !== null && sameName(x.title, box.name)) : undefined;
    status = box.name.trim() && box.folder.trim()
      ? n
        ? { ok: true, text: `✓ ${n.title} exists` }
        : { ok: true, text: `+ “${box.name.trim()}” will be created${f ? '' : ` in a new folder “${box.folder.trim()}”`} when you send` }
      : null;
    const inFolder = f ? notes.filter((x) => x.folder_id === f.id && x.title !== null) : notes.filter((x) => x.title !== null);
    const sugg = inFolder.filter((x) => box.name.trim() && x.title!.toLowerCase().includes(box.name.trim().toLowerCase()) && !sameName(x.title!, box.name)).slice(0, 5);
    body = (
      <>
        <label className="box-where">
          Folder
          <input className="field" list="link-folders" value={box.folder} onChange={(e) => onChange({ ...box, folder: e.target.value })} onKeyDown={keys} />
          <datalist id="link-folders">{folderOptions.map((x) => <option key={x.id} value={x.name} />)}</datalist>
        </label>
        <input className="field" autoFocus placeholder="Note title" value={box.name} enterKeyHint="done" onChange={(e) => onChange({ ...box, name: e.target.value })} onKeyDown={keys} />
        {sugg.length > 0 && (
          <div className="sugg">
            {sugg.map((x) => (
              <button key={x.id} onClick={() => onChange({ ...box, name: x.title!, folder: folders.find((ff) => ff.id === x.folder_id)?.name ?? box.folder })}>
                {x.title}
              </button>
            ))}
          </div>
        )}
      </>
    );
  }
  const can = box.kind === 'date' ? !!status?.ok : box.kind === 'flink' ? !!box.name.trim() : !!box.name.trim() && !!box.folder.trim();
  return (
    <>
      <div className="box-backdrop" onClick={onCancel} />
      <div className="name-box" role="dialog" aria-label={title}>
        <div className="name-box-title">{title}</div>
        {body}
        {status && <div className={`box-status${status.ok ? '' : ' bad'}`}>{status.text}</div>}
        <div className="row-buttons">
          <button className="btn" onClick={onCancel}>Cancel</button>
          <button className="btn primary" onClick={onConfirm} disabled={!can}>OK</button>
        </div>
      </div>
    </>
  );
}
