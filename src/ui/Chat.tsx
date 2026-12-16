import { playSound } from '../lib/sounds';
import { folderPath } from '../shared/resolver';
import { useLiveQuery } from 'dexie-react-hooks';
import { memo, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  currentUser, deleteDate, deleteEntry, undoMessage, undoOffer, UNDO_BUTTON_MS, editCaption, editChecklist, editTextEntry, media, sendMessage, setEntrySide, toast, toggleItem,
  setGathered, vault,
} from '../lib/app';
import { db, type Reply } from '../lib/db';
import type { Ctx } from '../shared/resolver';
import type { Entry, EntryItem, Folder, Media, NoteDate, Side } from '../shared/types';
import { describeDate } from '../shared/dates';
import { fromEditable, hasLinks, type LinkDraft, plainText, segments, toEditable } from '../shared/links';
import { Icon } from './Icon';
import { LockedPanel, useVaultOpen } from './Locks';
import { isSealed } from '../lib/vault';
import { embedUrl } from './Links';
import { Composer } from './Composer';
import { timeLabel, useHold, useNameOf, usePrefs } from './hooks';
import { openTranscript } from './Transcript';
import { MediaGroup } from './Media';
import { Sheet, useUi } from './ui';
import { permIn, type ViewFolder } from '../lib/folders';
import { lockEntry, unlockEntry } from '../lib/sharing';
import { personColor } from './Friends';
import { firstUrl, Linkified, PreviewCard, usePreview } from './Preview';

export interface ChatProps {
  mode: Ctx['mode'];
  folderId: string;
  /** The note whose bubbles are shown (and which plain text goes to, except at home). */
  noteId: string | null;
  /** The version on screen (default: the current one). */
  versionId?: string | null;
  thread: string;
  label: string;
  placeholder?: string;
  folders: Folder[];
  empty?: React.ReactNode;
  header?: React.ReactNode;
}

type Item = { kind: 'entry'; at: string; entry: Entry; from?: Source } | { kind: 'reply'; at: string; reply: Reply };
/** Where a gathered message was written. */
type Source = { label: string; folderId: string; noteId: string; central: boolean };

export function Chat(p: ChatProps) {
  const ui = useUi();
  const prefs = usePrefs();
  const [side, setSide] = useState<Side>('right');
  const [mergeId, setMergeId] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const undo = useSyncExternalStore(undoOffer.subscribe, undoOffer.get);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!undo) return;
    const t = setInterval(() => {
      if (Date.now() > undo.until) undoOffer.set(null);
      else tick((n) => n + 1);
    }, 1000);
    return () => clearInterval(t);
  }, [undo]);
  async function runUndo() {
    if (!undo) return;
    const id = undo.msgId;
    undoOffer.set(null);
    await undoMessage(id, p.thread);
  }
  // desktop: Ctrl/Cmd+Z with nothing typed undoes the last send
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && undo) {
        const el = document.activeElement as HTMLTextAreaElement | null;
        if (el && 'value' in el && el.value) return;
        e.preventDefault();
        void runUndo();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [undo]);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const me = currentUser();
  // shared folders: bubbles sit on their author's side, with names on others'
  const shared = !!(p.folders.find((f) => f.id === p.folderId) as ViewFolder | undefined)?.shared;
  const can = useLiveQuery(async () => {
    if (!shared || !me) return { add: true, edit: true, delete: true };
    const [fs, ms] = await Promise.all([db.folders.toArray(), db.folder_members.toArray()]);
    return { add: permIn(p.folderId, 'add', fs, ms, me), edit: permIn(p.folderId, 'edit', fs, ms, me), delete: permIn(p.folderId, 'delete', fs, ms, me) };
  }, [shared, p.folderId, me]) ?? { add: true, edit: true, delete: true };
  const nameOf = useNameOf();
  const authorList = useLiveQuery(async () => (shared ? await db.profiles.toArray() : []), [shared]);
  const authors = authorList && new Map(authorList.map((x) => [x.id, nameOf(x.id, x.display_name, x.username)]));

  // put an earlier text back (it becomes the newest version; nothing is lost)
  async function restoreVersion(e: Entry, body: string) {
    if (shared) {
      const holder = await lockEntry(e.id);
      if (holder) return toast(holder);
    }
    const err = await editTextEntry(e.id, body);
    if (shared) unlockEntry(e.id);
    toast(err ?? 'Restored that version.');
    if (!err) ui.close();
  }

  // editing a bubble in a shared folder holds a lock so two people don't clash
  async function startEditing(e: Entry) {
    if (shared && e.type !== 'media') {
      const holder = await lockEntry(e.id);
      if (holder) return toast(holder);
    }
    setEditing(e.id);
  }
  useEffect(() => {
    if (!editing || !shared) return;
    const id = editing;
    const t = setInterval(() => void lockEntry(id), 60_000);
    return () => {
      clearInterval(t);
      unlockEntry(id);
    };
  }, [editing, shared]);

  const vaultOpen = useVaultOpen();
  const data = useLiveQuery(async () => {
    let entries: Entry[] = [];
    let items: EntryItem[] = [];
    const thisNote = p.noteId ? await db.notes.get(p.noteId) : undefined;
    // a locked note: nothing to show until the PIN opens it
    if (thisNote?.locked && !vault.isOpen) return { locked: true as const, name: thisNote.is_central ? null : thisNote.title };
    if (p.noteId) {
      const versions = await db.note_versions.where('note_id').equals(p.noteId).toArray();
      const v = versions.find((x) => x.id === p.versionId) ?? versions.find((x) => x.is_current) ?? versions[0];
      if (v) {
        entries = await db.entries.where('version_id').equals(v.id).toArray();
        items = await db.entry_items.where('entry_id').anyOf(entries.map((e) => e.id)).toArray();
      }
      if (thisNote?.locked) {
        entries = await Promise.all(entries.map(async (e) => (isSealed(e.body) ? { ...e, body: await vault.open(e.body) } : e)));
        items = await Promise.all(items.map(async (i) => (isSealed(i.text) ? { ...i, text: await vault.open(i.text) } : i)));
      }
    }
    // a gathering note: every message elsewhere with its word (in the current version of its note)
    const note = p.noteId ? await db.notes.get(p.noteId) : undefined;
    const gathered: Entry[] = [];
    const hidden: Entry[] = [];
    const sources = new Map<string, Source>();
    const q = note?.search_query?.trim().toLowerCase();
    if (q && note) {
      const [allVersions, allNotes, allEntries, allItems] = await Promise.all([db.note_versions.toArray(), db.notes.toArray(), db.entries.toArray(), db.entry_items.toArray()]);
      const current = new Map(allVersions.filter((v) => v.is_current && v.note_id !== note.id).map((v) => [v.id, v.note_id]));
      const noteById = new Map(allNotes.map((n) => [n.id, n]));
      const itemHit = new Set(allItems.filter((i) => i.text.toLowerCase().includes(q)).map((i) => i.entry_id));
      const off = new Set(note.search_hidden ?? []);
      for (const e of allEntries) {
        const nid = current.get(e.version_id);
        if (!nid) continue;
        const src = noteById.get(nid);
        if (!src || src.locked) continue; // locked notes are never gathered
        if (!plainText(e.body, false).toLowerCase().includes(q) && !itemHit.has(e.id)) continue;
        const folder = p.folders.find((f) => f.id === src.folder_id);
        const where = folder ? folderPath(folder.id, p.folders).join(' › ') : 'a folder';
        sources.set(e.id, { label: src.is_central ? where : `${where} › ${src.title}`, folderId: src.folder_id, noteId: src.id, central: src.is_central });
        (off.has(e.id) ? hidden : gathered).push(e);
      }
      if (gathered.length) items = items.concat(allItems.filter((i) => gathered.some((g) => g.id === i.entry_id)));
    }
    const shownIds = [...entries, ...gathered];
    const replies = await db.replies.where('thread').equals(p.thread).toArray();
    const mediaRows = await db.media.where('entry_id').anyOf(shownIds.filter((e) => e.type === 'media').map((e) => e.id)).toArray();
    const dates = shownIds.length ? await db.note_dates.where('entry_id').anyOf(shownIds.map((e) => e.id)).toArray() : [];
    return { locked: false as const, entries, items, replies, mediaRows, dates, gathered, hidden, sources, query: note?.search_query ?? null };
  }, [p.noteId, p.versionId, p.thread, p.folders, vaultOpen]);
  const shut = data?.locked ? data : null;
  const open = data && !data.locked ? data : undefined;

  // bubbles only redraw when their own content changes; their buttons call the latest handlers
  const latest = useRef({ hold: (_e: Entry) => {}, toggle: (_id: string) => {}, done: (_e: Entry, _t: string | null) => {} });
  latest.current = {
    hold: (e) => bubbleMenu(e),
    toggle: (id) => void toggleItem(id),
    done: async (e, text) => {
      setEditing(null);
      if (text === null) return;
      await report(
        e.type === 'checklist' ? await editChecklist(e, text) : e.type === 'media' ? await editCaption(e.id, text) : await editTextEntry(e.id, text),
      );
    },
  };

  const list: Item[] = [
    ...(open?.entries ?? []).map((e): Item => ({ kind: 'entry', at: e.created_at, entry: e })),
    ...(open?.gathered ?? []).map((e): Item => ({ kind: 'entry', at: e.created_at, entry: e, from: open!.sources.get(e.id) })),
    ...(open?.replies ?? []).map((r): Item => ({ kind: 'reply', at: r.created_at, reply: r })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const mediaOf = (id: string) => (open?.mediaRows ?? []).filter((m) => m.entry_id === id);
  const itemsOf = (id: string) => (open?.items ?? []).filter((i) => i.entry_id === id).sort((a, b) => a.position - b.position);
  const datesOf = (id: string) => (open?.dates ?? []).filter((d) => d.entry_id === id).sort((a, b) => a.start_date.localeCompare(b.start_date));
  const mergeEntry = open?.entries.find((e) => e.id === mergeId);
  const mergeText = mergeEntry ? plainText(mergeEntry.body) || 'date' : '';

  // stay pinned to the bottom unless the user scrolled up
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [list.length, open]);
  useEffect(() => {
    stick.current = true;
    setMergeId(null);
  }, [p.noteId, p.versionId, p.thread]);

  async function onSend(text: string, files: File[], links: LinkDraft[]) {
    stick.current = true;
    // a bubble picked with "Merge into this" takes the next message, + or not
    if (mergeId && files.length === 0 && !text.trim().startsWith('+')) text = `+${text.replace(/^\s+/, '')}`;
    const plan = await sendMessage(
      text,
      { mode: p.mode, folderId: p.folderId, noteId: p.mode === 'note' ? p.noteId : null, versionId: p.mode === 'note' ? p.versionId : null, side, mergeTargetId: mergeId },
      { thread: p.thread, displayedNoteId: p.noteId },
      files,
      links,
    );
    if (plan.ok) playSound('send');
    if (plan.ok && text.trim().startsWith('+')) setMergeId(null);
    // the home chat stays put when you jot something; typing just a folder's or note's
    // name (nothing else, so nothing is saved) opens it
    const justAName = plan.ops.length === 0;
    if (plan.navigate && plan.open && (p.mode !== 'home' || justAName)) {
      if (plan.open.noteId) ui.push({ name: 'note', id: plan.open.noteId });
      else ui.push({ name: 'folder', id: plan.open.folderId, mode: 'chat' });
    }
  }

  function openReply(r: Reply) {
    if (!r.open) return;
    if (r.open.noteId) ui.push({ name: 'note', id: r.open.noteId });
    else ui.push({ name: 'folder', id: r.open.folderId, mode: 'chat' });
  }

  async function report(err: string | null) {
    if (err) toast(err);
  }

  function openSource(src: Source) {
    ui.push(src.central ? { name: 'folder', id: src.folderId, mode: 'chat' } : { name: 'note', id: src.noteId });
  }
  /** A message gathered by the word: take it out of this note, or go to where it was written. */
  function gatheredMenu(e: Entry, src: Source) {
    ui.actions(plainText(e.body).slice(0, 60) || 'Message', [
      { label: 'Remove from this note', hint: 'It stays where it was written', run: () => void setGathered(p.noteId!, e.id, false) },
      { label: 'Open where it was written', hint: src.label, run: () => openSource(src) },
      { label: 'Copy text', run: () => void navigator.clipboard?.writeText(plainText(e.body, false)).then(() => toast('Copied.')) },
    ]);
  }
  function showRemoved() {
    const rows = open?.hidden ?? [];
    ui.actions(
      rows.length ? 'Taken out of this note' : 'Nothing taken out',
      rows.map((e) => ({ label: plainText(e.body, false).slice(0, 70) || 'Message', hint: `Put back · ${open?.sources.get(e.id)?.label ?? ''}`, run: () => void setGathered(p.noteId!, e.id, true) })),
    );
  }

  function bubbleMenu(e: Entry) {
    const isMedia = e.type === 'media';
    const mine = mediaOf(e.id).filter((m) => m.uploader_id === currentUser() && m.status === 'ready');
    const ds = datesOf(e.id);
    const readable = mediaOf(e.id).filter((m) => m.type === 'image' || m.type === 'video');
    ui.actions(e.type === 'checklist' ? `List “${e.body}”` : isMedia ? 'Photos and videos' : 'Bubble', [
      ...(readable.length
        ? [{
            label: 'Make a transcript',
            hint: 'Turn the text in it into a note',
            run: async () => {
              const v = await db.note_versions.get(e.version_id);
              const n = v ? await db.notes.get(v.note_id) : undefined;
              if (!n) return toast('This message isn’t in a note any more.');
              openTranscript(ui, readable, n.folder_id);
            },
          }]
        : []),
      ...(e.type === 'link' ? [] : [{ label: isMedia ? 'Edit caption' : 'Edit', disabled: !can.edit, hint: can.edit ? undefined : 'not allowed here', run: () => startEditing(e) }]),
      ...(e.edited_at && (e.type === 'text' || e.type === 'checklist') ? [{ label: 'See edits', run: () => ui.show(<EditsSheet entry={e} canRestore={can.edit} onRestore={(body) => restoreVersion(e, body)} onClose={ui.close} />) }] : []),
      ...ds.map((d) => ({
        label: `Remove date ${describeDate(d, todayStr())}`,
        run: async () => {
          if (await ui.confirm(`The date ${describeDate(d, todayStr())} will be removed from this bubble${d.reminder ? ' (and its reminder)' : ''}. This is permanent.`, 'Remove date')) {
            await report(await deleteDate(d.id));
          }
        },
      })),
      ...(isMedia
        ? mine.length
          ? [{ label: 'Regenerate display copies', hint: 'Uses your quality setting', run: () => media.regenerate(mine.map((m) => m.id)) }]
          : []
        : [{ label: 'Merge into this', hint: 'Next message goes here', run: () => setMergeId(e.id) }]),
      ...(shared ? [] : [{ label: `Move to the ${e.side === 'right' ? 'left' : 'right'}`, run: async () => report(await setEntrySide(e.id, e.side === 'right' ? 'left' : 'right')) }]),
      {
        label: 'Delete',
        danger: true,
        disabled: !can.delete,
        hint: can.delete ? undefined : 'not allowed here',
        run: async () => {
          if (await ui.confirm('This bubble will be deleted permanently.')) await report(await deleteEntry(e.id));
        },
      },
    ]);
  }

  if (shut)
    return (
      <div className="chat">
        <div className="thread">
          {p.header}
          <LockedPanel name={shut.name} />
        </div>
      </div>
    );

  return (
    <div className="chat">
      <div
        className="thread"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {p.header}
        {open?.query && (
          <div className="gather-bar" role="status">
            <Icon name="search" size={15} />
            <span>
              Gathering every chat with <b>“{open.query}”</b> · {open.gathered.length}
            </span>
            {open.hidden.length > 0 && <button className="link-btn" onClick={showRemoved}>{open.hidden.length} taken out</button>}
          </div>
        )}
        <div className="spacer" />
        {open && list.length === 0 && p.empty}
        {list.map((it, i) =>
          it.kind === 'entry' ? (
            <Bubble
              key={it.entry.id}
              entry={shared ? { ...it.entry, side: it.entry.author_id === me ? 'right' : 'left' } : it.entry}
              author={
                shared && it.entry.author_id !== me && !(i > 0 && list[i - 1].kind === 'entry' && (list[i - 1] as { entry: Entry }).entry.author_id === it.entry.author_id)
                  ? { id: it.entry.author_id, name: authors?.get(it.entry.author_id) ?? 'Someone' }
                  : undefined
              }
              items={itemsOf(it.entry.id)}
              media={mediaOf(it.entry.id)}
              dates={datesOf(it.entry.id)}
              selected={mergeId === it.entry.id}
              editing={editing === it.entry.id}
              onHold={() => (it.from ? gatheredMenu(it.entry, it.from) : latest.current.hold(it.entry))}
              source={it.from?.label}
              onSource={it.from ? () => openSource(it.from!) : undefined}
              onToggle={(id) => latest.current.toggle(id)}
              onDoneEditing={(text) => latest.current.done(it.entry, text)}
            />
          ) : (
            <ReplyView key={`r${it.reply.id}`} reply={it.reply} onOpen={() => openReply(it.reply)} />
          ),
        )}
      </div>
      {undo && (
        <div className="undo-bar" role="status">
          <span>Sent</span>
          <button className="undo-btn" onClick={runUndo}>Undo</button>
          <span className="undo-time">{Math.max(0, Math.ceil((undo.until - Date.now()) / 1000))}s</span>
          <span key={undo.msgId} className="undo-track" style={{ animationDuration: `${UNDO_BUTTON_MS}ms`, animationDelay: `${-(UNDO_BUTTON_MS - Math.max(0, undo.until - Date.now()))}ms` }} />
        </div>
      )}
      <Composer
        mode={p.mode}
        label={p.label}
        placeholder={p.placeholder}
        folders={p.folders}
        folderId={p.folderId}
        side={side}
        onFlip={shared ? undefined : () => setSide((s) => (s === 'right' ? 'left' : 'right'))}
        merging={!!mergeEntry}
        mergeLabel={mergeEntry ? (mergeEntry.type === 'checklist' ? `list “${mergeEntry.body}”` : `“${mergeText.slice(0, 20)}${mergeText.length > 20 ? '…' : ''}”`) : null}
        onClearMerge={() => setMergeId(null)}
        onSend={onSend}
        uploadLimitMb={prefs.uploadLimitMb}
      />
    </div>
  );
}

function ReplyView({ reply, onOpen }: { reply: Reply; onOpen(): void }) {
  return (
    <div className="reply-block">
      {reply.echo && <div className="bubble-row right"><div className="bubble echo">{reply.echo}</div></div>}
      <div className={`reply ${reply.status}`}>
        <span>{reply.text}</span>
        {reply.open && reply.status === 'ok' && (
          <button className="link" onClick={onOpen}>Open</button>
        )}
      </div>
    </div>
  );
}

interface BubbleProps {
  entry: Entry;
  /** Shown above someone else's bubbles in a shared folder. */
  author?: { id: string; name: string };
  items: EntryItem[];
  media: Media[];
  dates: NoteDate[];
  selected: boolean;
  editing: boolean;
  onHold(): void;
  onToggle(itemId: string): void;
  onDoneEditing(text: string | null): void;
  /** A gathered message: where it was written (tap to go there). */
  source?: string;
  onSource?: () => void;
}

const rowsSig = (rows: { id: string; updated_at?: string; status?: string }[]) => rows.map((r) => `${r.id}:${r.updated_at ?? ''}:${r.status ?? ''}`).join(',');
const Bubble = memo(BubbleView, (a, b) =>
  a.entry.id === b.entry.id && a.entry.body === b.entry.body && a.entry.side === b.entry.side && a.entry.type === b.entry.type &&
  a.entry.updated_at === b.entry.updated_at && a.entry.edited_at === b.entry.edited_at &&
  a.author?.name === b.author?.name && a.selected === b.selected && a.editing === b.editing &&
  rowsSig(a.items) === rowsSig(b.items) && rowsSig(a.media) === rowsSig(b.media) && rowsSig(a.dates) === rowsSig(b.dates) && a.source === b.source);

function BubbleView({ entry, author, items, media: mediaRows, dates, selected, editing, onHold, onToggle, onDoneEditing, source, onSource }: BubbleProps) {
  const hold = useHold(onHold);
  const ui = useUi();
  // links show as "#work" while editing and go back to links on save
  const editable = toEditable(entry.body);
  // a date already shown inside the text (a date link) doesn't get a second chip
  const chipDates = dates.filter((d) => !entry.body.includes(`⟦d:${d.start_date}|`) || d.reminder || d.repeats_yearly || d.repeat || d.end_date);
  const initial = entry.type === 'checklist' ? [entry.body, ...items.map((i) => `- ${i.text}`)].join('\n') : editable.text;
  const [draft, setDraft] = useState(initial);
  useEffect(() => {
    if (editing) setDraft(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  return (
    <div className={`bubble-row ${entry.side}${author ? ' has-author' : ''}`}>
      {author && <div className="bubble-author" style={{ color: personColor(author.id) }}>{author.name}</div>}
      <div className={`bubble ${entry.type}${selected ? ' selected' : ''}${editing ? ' editing' : ''}`} {...(editing ? {} : hold)}>
        {editing ? (
          <div className="edit">
            <textarea autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} rows={Math.min(10, draft.split('\n').length + 1)} />
            <div className="row-buttons">
              <button className="btn" onClick={() => onDoneEditing(null)}>Cancel</button>
              <button className="btn primary" onClick={() => onDoneEditing(entry.type === 'checklist' ? draft : fromEditable(draft, editable.links))}>Save</button>
            </div>
          </div>
        ) : entry.type === 'media' ? (
          <>
            <MediaGroup items={mediaRows} caption={entry.body} />
            {entry.body && <div className="text caption"><RichText body={entry.body} /></div>}
          </>
        ) : entry.type === 'checklist' ? (
          <>
            <div className="list-name">{entry.body}</div>
            <ol className="items">
              {items.map((i, n) => (
                <li key={i.id}>
                  <button
                    className={`item${i.done ? ' done' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggle(i.id);
                    }}
                    aria-label={`${i.done ? 'Uncross' : 'Cross off'} ${i.text}`}
                    aria-pressed={i.done}
                  >
                    <span className="num">{n + 1}.</span>
                    <span className="label">{i.text}</span>
                  </button>
                </li>
              ))}
            </ol>
          </>
        ) : entry.type === 'link' ? (
          <LinkCard body={entry.body} />
        ) : entry.body ? (
          <>
            <div className="text"><RichText body={entry.body} /></div>
            {entry.type === 'text' && !editing && firstUrl(entry.body) && <PreviewCard url={firstUrl(entry.body)!} />}
          </>
        ) : null}
        {!editing && chipDates.length > 0 && (
          <div className="date-chips">
            {chipDates.map((d) => (
              <button
                key={d.id}
                className="date-chip"
                onClick={(e) => {
                  e.stopPropagation();
                  ui.push({ name: 'calendar', day: d.start_date });
                }}
              >
                <Icon name={d.reminder ? 'bell' : 'calendar'} size={14} />
                {describeDate(d, todayStr())}
              </button>
            ))}
          </div>
        )}
        {!editing && (
          <div className="meta">
            {entry.edited_at && <span>edited · </span>}
            {timeLabel(entry.created_at)}
          </div>
        )}
      </div>
      {source && (
        <button className="bubble-source" onClick={onSource} title="Open where it was written">
          from {source}
        </button>
      )}
    </div>
  );
}

const todayStr = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/** Bubble text with links as tappable chips; a link to something deleted is gray text. */
export function RichText({ body }: { body: string }) {
  const ui = useUi();
  const known = useLiveQuery(async () => {
    if (!hasLinks(body)) return null;
    const segs = segments(body);
    const f = segs.flatMap((x) => ('kind' in x && x.kind === 'f' ? [x.target] : []));
    const n = segs.flatMap((x) => ('kind' in x && x.kind === 'n' ? [x.target] : []));
    const folders = await db.folders.bulkGet(f);
    const notes = await db.notes.bulkGet(n);
    return {
      folders: new Map(folders.filter(Boolean).map((x) => [x!.id, x!])),
      notes: new Map(notes.filter(Boolean).map((x) => [x!.id, x!])),
    };
  }, [body]);
  if (!hasLinks(body)) return <Linkified text={body} />;
  return (
    <>
      {segments(body).map((sg, i) => {
        if ('text' in sg) return <span key={i}><Linkified text={sg.text} /></span>;
        if (sg.kind === 'd') {
          return (
            <button key={i} className="link-chip date" onClick={(e) => { e.stopPropagation(); ui.push({ name: 'calendar', day: sg.target }); }}>
              <Icon name="calendar" size={13} />{sg.label}
            </button>
          );
        }
        const target = sg.kind === 'f' ? known?.folders.get(sg.target) : known?.notes.get(sg.target);
        const name = target ? ('name' in target ? target.name : target.title ?? sg.label) : sg.label;
        if (known && !target) return <span key={i} className="link-chip gone" title="Deleted">{sg.kind === 'f' ? '#' : '*'}{sg.label}</span>;
        return (
          <button
            key={i}
            className={`link-chip ${sg.kind === 'f' ? 'folder' : 'note'}`}
            style={target && 'color' in target ? ({ '--chip': target.color } as React.CSSProperties) : undefined}
            onClick={(e) => {
              e.stopPropagation();
              if (sg.kind === 'f') ui.push({ name: 'folder', id: sg.target, mode: 'chat' });
              else ui.push({ name: 'note', id: sg.target });
            }}
          >
            {sg.kind === 'f' ? '#' : '*'}{name}
          </button>
        );
      })}
    </>
  );
}

export function parseLinkBody(body: string): { url: string; title: string } | null {
  try {
    const j = JSON.parse(body);
    return typeof j?.url === 'string' ? { url: j.url, title: typeof j.title === 'string' ? j.title : j.url } : null;
  } catch {
    return null;
  }
}

/** A link bubble (shared from the Links tab). */
function LinkCard({ body }: { body: string }) {
  const ui = useUi();
  const l = parseLinkBody(body);
  const preview = usePreview(l?.url ?? null);
  if (!l) return <div className="text">{body}</div>;
  let host = l.url;
  try {
    host = new URL(l.url).hostname.replace(/^www\./, '');
  } catch {
    /* keep */
  }
  const open = () => {
    const embed = embedUrl(l.url);
    if (embed) ui.show(<Sheet title={l.title} onClose={ui.close}><iframe className="link-frame sheet-frame" src={embed} title={l.title} /></Sheet>);
    else window.open(l.url, '_blank', 'noopener');
  };
  if (preview) return <PreviewCard url={l.url} onOpen={open} />;
  return (
    <button
      className="link-card"
      onClick={(e) => {
        e.stopPropagation();
        open();
      }}
    >
      <span className="link-card-icon" aria-hidden="true">🔗</span>
      <span className="link-card-main">
        <span className="link-card-title">{l.title}</span>
        <span className="link-card-host">{host}</span>
      </span>
    </button>
  );
}

/** Every version of a bubble, newest first, with who wrote each and when. */
function EditsSheet({ entry, canRestore, onRestore, onClose }: { entry: Entry; canRestore: boolean; onRestore(body: string): void; onClose: () => void }) {
  const ui = useUi();
  // (opened, for a locked note: the vault is open whenever its bubbles are showing)
  const opened = async <T extends { body: string }>(x: T): Promise<T> => ({ ...x, body: await vault.open(x.body).catch(() => '🔒') });
  const live = useLiveQuery(async () => { const e = await db.entries.get(entry.id); return e && opened(e); }, [entry.id]) ?? entry;
  const edits = useLiveQuery(async () => Promise.all((await db.entry_edits.where('entry_id').equals(entry.id).toArray()).map(opened)), [entry.id]) ?? [];
  const nameOf = useNameOf();
  const people = useLiveQuery(() => db.profiles.toArray(), []) ?? [];
  const names = new Map(people.map((p) => [p.id, nameOf(p.id, p.display_name, p.username)]));
  const me = currentUser();
  const who = (id: string | null | undefined) => (id ? (id === me ? 'You' : names.get(id) ?? 'Someone') : 'Someone');
  const versions = [
    { key: 'now', body: live.body, by: live.edited_by ?? (edits.length ? null : live.author_id), at: live.edited_at ?? live.created_at, current: true },
    ...[...edits]
      .sort((a, b) => b.written_at.localeCompare(a.written_at) || b.created_at.localeCompare(a.created_at))
      .map((x) => ({ key: x.id, body: x.body, by: x.written_by, at: x.written_at, current: false })),
  ];
  return (
    <Sheet title="Edits" onClose={onClose}>
      <div className="actions scroll edits">
        {versions.length === 1 && <p className="hint">The earlier versions arrive with the next sync.</p>}
        {versions.length > 1 && <p className="hint">{canRestore ? 'Tap an earlier version to bring it back.' : "You can't edit in this folder, so versions can't be restored here."}</p>}
        {versions.map((v, i) => (
          <div
            key={v.key}
            className={`edit-version${v.current ? ' current' : ''}${!v.current && canRestore ? ' restorable' : ''}`}
            role={!v.current && canRestore ? 'button' : undefined}
            tabIndex={!v.current && canRestore ? 0 : undefined}
            onClick={async () => {
              if (v.current || !canRestore || v.body === live.body) return;
              if (await ui.confirm('Bring back this version? The current text stays in the history.', 'Restore')) onRestore(v.body);
            }}
          >
            <div className="edit-meta">
              <strong>{who(v.by)}</strong> · {timeLabel(v.at)}
              {v.current ? ' · now' : i === versions.length - 1 ? ' · original' : ''}
            </div>
            <div className="edit-body">{plainText(v.body)}</div>
          </div>
        ))}
      </div>
    </Sheet>
  );
}

