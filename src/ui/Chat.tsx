import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  currentUser, deleteEntry, undoMessage, undoOffer, UNDO_BUTTON_MS, editCaption, editChecklist, editTextEntry, media, sendMessage, setEntrySide, toast, toggleItem,
} from '../lib/app';
import { db, type Reply } from '../lib/db';
import type { Ctx } from '../shared/resolver';
import type { Entry, EntryItem, Folder, Media, Side } from '../shared/types';
import { Composer } from './Composer';
import { timeLabel, useHold, usePrefs } from './hooks';
import { MediaGroup } from './Media';
import { useUi } from './ui';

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

type Item = { kind: 'entry'; at: string; entry: Entry } | { kind: 'reply'; at: string; reply: Reply };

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

  const data = useLiveQuery(async () => {
    let entries: Entry[] = [];
    let items: EntryItem[] = [];
    if (p.noteId) {
      const versions = await db.note_versions.where('note_id').equals(p.noteId).toArray();
      const v = versions.find((x) => x.id === p.versionId) ?? versions.find((x) => x.is_current) ?? versions[0];
      if (v) {
        entries = await db.entries.where('version_id').equals(v.id).toArray();
        items = await db.entry_items.where('entry_id').anyOf(entries.map((e) => e.id)).toArray();
      }
    }
    const replies = await db.replies.where('thread').equals(p.thread).toArray();
    const mediaRows = await db.media.where('entry_id').anyOf(entries.filter((e) => e.type === 'media').map((e) => e.id)).toArray();
    return { entries, items, replies, mediaRows };
  }, [p.noteId, p.versionId, p.thread]);

  const list: Item[] = [
    ...(data?.entries ?? []).map((e): Item => ({ kind: 'entry', at: e.created_at, entry: e })),
    ...(data?.replies ?? []).map((r): Item => ({ kind: 'reply', at: r.created_at, reply: r })),
  ].sort((a, b) => a.at.localeCompare(b.at));

  const mediaOf = (id: string) => (data?.mediaRows ?? []).filter((m) => m.entry_id === id);
  const itemsOf = (id: string) => (data?.items ?? []).filter((i) => i.entry_id === id).sort((a, b) => a.position - b.position);
  const mergeEntry = data?.entries.find((e) => e.id === mergeId);

  // stay pinned to the bottom unless the user scrolled up
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [list.length, data]);
  useEffect(() => {
    stick.current = true;
    setMergeId(null);
  }, [p.noteId, p.versionId, p.thread]);

  async function onSend(text: string, files: File[]) {
    stick.current = true;
    // a bubble picked with "Merge into this" takes the next message, + or not
    if (mergeId && files.length === 0 && !text.trim().startsWith('+')) text = `+${text.replace(/^\s+/, '')}`;
    const plan = await sendMessage(
      text,
      { mode: p.mode, folderId: p.folderId, noteId: p.mode === 'note' ? p.noteId : null, versionId: p.mode === 'note' ? p.versionId : null, side, mergeTargetId: mergeId },
      { thread: p.thread, displayedNoteId: p.noteId },
      files,
    );
    if (plan.ok && text.trim().startsWith('+')) setMergeId(null);
    if (plan.navigate && plan.open) {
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

  function bubbleMenu(e: Entry) {
    const isMedia = e.type === 'media';
    const mine = mediaOf(e.id).filter((m) => m.uploader_id === currentUser() && m.status === 'ready');
    ui.actions(e.type === 'checklist' ? `List “${e.body}”` : isMedia ? 'Photos and videos' : 'Bubble', [
      { label: isMedia ? 'Edit caption' : 'Edit', run: () => setEditing(e.id) },
      ...(isMedia
        ? mine.length
          ? [{ label: 'Regenerate display copies', hint: 'Uses your quality setting', run: () => media.regenerate(mine.map((m) => m.id)) }]
          : []
        : [{ label: 'Merge into this', hint: 'Next message goes here', run: () => setMergeId(e.id) }]),
      { label: `Move to the ${e.side === 'right' ? 'left' : 'right'}`, run: async () => report(await setEntrySide(e.id, e.side === 'right' ? 'left' : 'right')) },
      {
        label: 'Delete',
        danger: true,
        run: async () => {
          if (await ui.confirm('This bubble will be deleted permanently.')) await report(await deleteEntry(e.id));
        },
      },
    ]);
  }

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
        <div className="spacer" />
        {data && list.length === 0 && p.empty}
        {list.map((it) =>
          it.kind === 'entry' ? (
            <Bubble
              key={it.entry.id}
              entry={it.entry}
              items={itemsOf(it.entry.id)}
              media={mediaOf(it.entry.id)}
              selected={mergeId === it.entry.id}
              editing={editing === it.entry.id}
              onHold={() => bubbleMenu(it.entry)}
              onToggle={(id) => toggleItem(id)}
              onDoneEditing={async (text) => {
                setEditing(null);
                if (text === null) return;
                await report(
                  it.entry.type === 'checklist'
                    ? await editChecklist(it.entry, text)
                    : it.entry.type === 'media'
                      ? await editCaption(it.entry.id, text)
                      : await editTextEntry(it.entry.id, text),
                );
              }}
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
        onFlip={() => setSide((s) => (s === 'right' ? 'left' : 'right'))}
        merging={!!mergeEntry}
        mergeLabel={mergeEntry ? (mergeEntry.type === 'checklist' ? `list “${mergeEntry.body}”` : `“${mergeEntry.body.slice(0, 20)}${mergeEntry.body.length > 20 ? '…' : ''}”`) : null}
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
  items: EntryItem[];
  media: Media[];
  selected: boolean;
  editing: boolean;
  onHold(): void;
  onToggle(itemId: string): void;
  onDoneEditing(text: string | null): void;
}

function Bubble({ entry, items, media: mediaRows, selected, editing, onHold, onToggle, onDoneEditing }: BubbleProps) {
  const hold = useHold(onHold);
  const initial = entry.type === 'checklist' ? [entry.body, ...items.map((i) => `- ${i.text}`)].join('\n') : entry.body;
  const [draft, setDraft] = useState(initial);
  useEffect(() => {
    if (editing) setDraft(initial);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing]);

  return (
    <div className={`bubble-row ${entry.side}`}>
      <div className={`bubble ${entry.type}${selected ? ' selected' : ''}${editing ? ' editing' : ''}`} {...(editing ? {} : hold)}>
        {editing ? (
          <div className="edit">
            <textarea autoFocus value={draft} onChange={(e) => setDraft(e.target.value)} rows={Math.min(10, draft.split('\n').length + 1)} />
            <div className="row-buttons">
              <button className="btn" onClick={() => onDoneEditing(null)}>Cancel</button>
              <button className="btn primary" onClick={() => onDoneEditing(draft)}>Save</button>
            </div>
          </div>
        ) : entry.type === 'media' ? (
          <>
            <MediaGroup items={mediaRows} caption={entry.body} />
            {entry.body && <div className="text caption">{entry.body}</div>}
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
        ) : (
          <div className="text">{entry.body}</div>
        )}
        {!editing && (
          <div className="meta">
            {entry.edited_at && <span>edited · </span>}
            {timeLabel(entry.created_at)}
          </div>
        )}
      </div>
    </div>
  );
}
