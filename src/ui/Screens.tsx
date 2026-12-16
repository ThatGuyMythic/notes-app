import { inkOn } from './color';
import { DEFAULT_SOUNDS, previewSound, SOUND_CHOICES, type SoundName, type SoundPrefs } from '../lib/sounds';
import { useMouseReorder, withOrder } from './reorder';
import { TourBanner, TutorialSection } from './Tour';
import { useLiveQuery } from 'dexie-react-hooks';
import { useSyncExternalStore, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  backend, createFolder, createNote, currentUser, downloadNoteText, deleteFolder, deleteNote, endSession, moveFolder, moveNote,
  deleteVersion, exportZip, media, newVersion, makeGatheringNote, pinFolder, pinSearch, stopGathering, renameFolder, renameNote, savePrefs, setFolderLook, setNoteColor, setNotePinned, sync, toast, unpin,
} from '../lib/app';
import { db, requestPersistence } from '../lib/db';
import { searchLinks, search, type SearchFilters, type SearchGroup, type SearchType } from '../lib/search';
import { folderPath, versionPosition } from '../shared/resolver';
import type { Folder, Note, SavedLink, Prefs } from '../shared/types';
import type { ViewFolder } from '../lib/folders';
import { MembersSheet, ShareSheet } from './Friends';
import { canInstall, install, isInstalled, isIphone, subscribeInstall } from '../lib/install';
import { FolderTile } from './FolderTile';
import { leaveFolder } from '../lib/sharing';
import { Chat } from './Chat';
import { Icon } from './Icon';
import { timeLabel, useFolderActivity, useHold, useMediaStatus, useMyFolders, useNoteActivity, usePrefs, useSyncStatus } from './hooks';
import { formatBytes } from '../lib/media/plan';
import { BottomBar, NavButton } from './nav';
import { PinChips } from './Pins';
import { WhiteboardScreen } from './Whiteboard';
import { LockSettings, toggleLock } from './Locks';
import { openSavedLink } from './Links';
import { BellButton, NotificationSettings } from './Notifications';
import { type SheetAction, useUi, Sheet } from './ui';

// ---------------------------------------------------------------------------
// shared bits

/** Each folder gets its own pattern and light spot, worked out from its id (stable on every device). */
function artOf(id: string) {
  const h = hash(id);
  return { pattern: h % 4, x: 15 + ((h >> 3) % 70), y: 10 + ((h >> 7) % 50), rot: (h >> 11) % 180 };
}

export function FolderAvatar({ folder, size = 40 }: { folder: Folder & { shared?: boolean }; size?: number }) {
  const art = artOf(folder.id);
  return (
    <div
      className={`avatar folder-art pat-${art.pattern}`}
      style={{ ['--c' as string]: folder.color, ['--px' as string]: `${art.x}%`, ['--py' as string]: `${art.y}%`, ['--rot' as string]: `${art.rot}deg`, width: size, height: size, fontSize: size * 0.45, color: inkOn(folder.color) }}
    >
      <span className="avatar-glyph">{folder.avatar || folder.name.charAt(0).toUpperCase()}</span>
      {folder.shared && (
        <span className="avatar-badge" title="Shared">
          <Icon name="group" size={Math.max(10, Math.round(size * 0.28))} />
        </span>
      )}
    </div>
  );
}

function descendants(id: string, folders: Folder[]) {
  const out = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const f of folders) if (f.parent_folder_id && out.has(f.parent_folder_id) && !out.has(f.id)) { out.add(f.id); grew = true; }
  }
  return out;
}

function useFolderMenu() {
  const ui = useUi();
  return (f: ViewFolder, folders: ViewFolder[]) => {
    const done = (err: string | null) => err && toast(err);
    const me = currentUser();
    const sharing: SheetAction[] = f.is_main
      ? []
      : [
          ...(f.shared || f.joined ? [{ label: 'People', run: () => ui.show(<MembersSheet folder={f} onClose={ui.close} />) }] : []),
          ...((!f.joined || f.owner_id === me) && !f.locked ? [{ label: f.is_shared ? 'Invite friends…' : 'Share…', run: () => ui.show(<ShareSheet folder={f} onClose={ui.close} />) }] : []),
        ];
    const parentLocked = !!folders.find((x) => x.id === f.parent_folder_id)?.locked;
    const lock: SheetAction[] =
      f.is_main || f.shared || f.joined
        ? []
        : [{
            label: f.locked ? 'Take the lock off' : 'Lock',
            disabled: f.locked && parentLocked,
            hint: f.locked ? (parentLocked ? 'the folder it’s in is locked' : undefined) : 'Keep everything in it behind your PIN',
            run: () => toggleLock(ui, 'folder', f.id, f.name, !f.locked),
          }];
    ui.actions(f.name, [
      ...sharing,
      ...lock,
      {
        label: f.joined ? 'Rename (just for me)' : 'Rename',
        run: async () => {
          const name = await ui.prompt(f.joined ? 'Your name for this folder (only you see it)' : 'Rename folder', f.name);
          if (name !== null) done(await renameFolder(f.id, name));
        },
      },
      {
        label: 'Move', disabled: f.is_main || f.joined, hint: f.joined ? 'shared with you' : undefined,
        run: async () => {
          const to = await ui.pickFolder('Move to…', folders, { allowTop: true, exclude: descendants(f.id, folders), current: f.parent_folder_id });
          if (to !== undefined) done(await moveFolder(f.id, to));
        },
      },
      {
        label: f.pinned ? 'Unpin from home' : 'Pin to home',
        run: async () => {
          done(f.pinned ? await unpin({ kind: 'folder', id: f.id }) : await pinFolder(f.id));
        },
      },
      {
        label: 'Color',
        run: async () => {
          const c = await ui.pickColor(f.color, 'Folder color');
          if (c) done(await setFolderLook(f.id, { color: c }));
        },
      },
      {
        label: 'Icon (emoji or letter)',
        run: async () => {
          const a = await ui.prompt('Folder icon — one emoji or letter, empty for the first letter', f.avatar ?? '');
          if (a !== null) done(await setFolderLook(f.id, { avatar: [...a.trim()].slice(0, 2).join('') || null }));
        },
      },
      { label: 'Export (zip)', run: () => exportZip({ kind: 'folder', id: f.id }).catch((e) => toast(`Export failed: ${(e as Error).message}`)) },
      ...(f.joined
        ? [{
            label: 'Leave folder', danger: true,
            run: async () => {
              if (!(await ui.confirm(`Leave “${f.name}”? You'll keep your own copy of everything in it as it is now; the others keep the folder.`, 'Leave'))) return;
              const err = await leaveFolder(f.id);
              toast(err ?? `You left “${f.name}”. Your copy is in your folders.`);
              if (!err && ui.route.name === 'folder' && ui.route.id === f.id) ui.reset({ name: 'folders' });
            },
          }]
        : []),
      {
        label: 'Delete', danger: true, disabled: f.is_main || f.joined, hint: f.joined ? 'leave it instead' : undefined,
        run: async () => {
          if (await ui.confirm(`"${f.name}" and everything inside it (sub-folders, notes, bubbles) will be deleted permanently.`)) {
            done(await deleteFolder(f.id));
            if (ui.route.name === 'folder' && ui.route.id === f.id) ui.back();
          }
        },
      },
    ]);
  };
}

function useNoteMenu() {
  const ui = useUi();
  return (n: Note, folders: Folder[], after?: () => void, extra: SheetAction[] = []) => {
    const done = (err: string | null) => err && toast(err);
    const folder = folders.find((f) => f.id === n.folder_id) as (Folder & { shared?: boolean }) | undefined;
    const lock: SheetAction[] =
      n.is_central || folder?.shared || folder?.is_shared
        ? []
        : [{
            label: n.locked ? 'Take the lock off' : 'Lock',
            disabled: n.locked && !!folder?.locked,
            hint: n.locked ? (folder?.locked ? 'the folder it’s in is locked' : undefined) : 'Keep it behind your PIN',
            run: () => toggleLock(ui, 'note', n.id, n.title ?? 'note', !n.locked),
          }];
    ui.actions(n.title ?? 'central', [
      ...extra,
      ...lock,
      ...(n.search_query
        ? [{
            label: 'Stop gathering',
            hint: `Chats with “${n.search_query}” stop showing here; what you typed in it stays`,
            run: async () => {
              if (await ui.confirm(`Stop gathering “${n.search_query}”? The gathered chats leave this note (they stay where they were written).`, 'Stop')) await stopGathering(n.id);
            },
          }]
        : []),
      {
        label: 'Rename',
        run: async () => {
          const t = await ui.prompt('Rename note', n.title ?? '');
          if (t !== null) done(await renameNote(n.id, t));
        },
      },
      {
        label: 'Color',
        run: async () => {
          const c = await ui.pickColor(n.color ?? null, 'Sticky note color', STICKY_COLORS, true);
          if (c !== null) done(await setNoteColor(n.id, c || null));
        },
      },
      {
        label: n.pinned ? 'Unpin' : 'Pin to top',
        run: async () => {
          done(await setNotePinned(n.id, !n.pinned));
        },
      },
      {
        label: 'Move',
        run: async () => {
          const to = await ui.pickFolder('Move to…', folders, { current: n.folder_id });
          if (to) done(await moveNote(n.id, to));
        },
      },
      { label: 'Download .txt', hint: 'The note as plain text', run: async () => { done(await downloadNoteText(n.id)); } },
      { label: 'Export (zip)', run: () => exportZip({ kind: 'note', id: n.id }).catch((e) => toast(`Export failed: ${(e as Error).message}`)) },
      {
        label: 'Delete', danger: true,
        run: async () => {
          if (await ui.confirm(`"${n.title}" and all its bubbles will be deleted permanently.`)) {
            done(await deleteNote(n.id));
            after?.();
          }
        },
      },
    ]);
  };
}

export const STICKY_COLORS = ['#fff1a6', '#ffd6e0', '#cfe6ff', '#d6f5cc', '#ffe1bd', '#e6dcff', '#c9f1ee', '#f6d1ff', '#ffe7a0', '#e2e8f0'];
const AUTO_STICKY = STICKY_COLORS.slice(0, 6);

function hash(s: string) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** Notes in a folder: pinned first, then most recently active. */
function sortNotes(notes: Note[], activity: Map<string, string> | undefined) {
  return notes
    .filter((n) => !n.is_central)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (activity?.get(b.id) ?? b.created_at).localeCompare(activity?.get(a.id) ?? a.created_at));
}

/** Applies a saved drag order, keeping pinned notes first; new notes go after. */
function applyOrder(sorted: Note[], order: string[] | undefined) {
  if (!order?.length) return sorted;
  const rank = new Map(order.map((id, i) => [id, i]));
  const byRank = (a: Note, b: Note) => (rank.get(a.id) ?? Infinity) - (rank.get(b.id) ?? Infinity);
  const pinned = sorted.filter((n) => n.pinned);
  const rest = sorted.filter((n) => !n.pinned);
  // stable: notes without a saved place keep their default order at the end
  return [...[...pinned].sort(byRank), ...[...rest].sort(byRank)];
}

function Sticky({
  note, onTap, onHold, current, small, mouseHold = false, extra,
}: { note: Note; onTap(): void; onHold(): void; current?: boolean; small?: boolean; mouseHold?: boolean; extra?: React.HTMLAttributes<HTMLDivElement> & { [k: string]: unknown } }) {
  const hold = useHold(onHold, onTap, { mouseHold });
  const board = useLiveQuery(() => (note.type === 'whiteboard' ? db.whiteboards.get(note.id) : undefined), [note.id, note.type]);
  const h = hash(note.id);
  const tilt = ((h % 7) - 3) * 0.6;
  return (
    <div
      {...extra}
      className={`sticky${small ? ' small' : ''}${current ? ' current' : ''}${extra?.className ? ` ${extra.className}` : ''}`}
      style={{ '--sticky': note.color || AUTO_STICKY[h % AUTO_STICKY.length], '--tilt': `${tilt}deg` } as React.CSSProperties}
      role="button"
      tabIndex={0}
      aria-label={`Note ${note.title}${note.pinned ? ', pinned' : ''}${note.locked ? ', locked' : ''}`}
      onKeyDown={(e) => e.key === 'Enter' && onTap()}
      {...hold}
      onPointerDown={(e) => {
        hold.onPointerDown(e);
        (extra?.onPointerDown as ((e: React.PointerEvent) => void) | undefined)?.(e);
      }}
    >
      {note.pinned && <span className="sticky-pin"><Icon name="pin" size={12} /></span>}
      {board?.preview_image && !note.locked && <img className="sticky-board" src={board.preview_image} alt="" draggable={false} />}
      <span className="sticky-title">
        {note.type === 'whiteboard' && (note.locked || !board?.preview_image) ? <Icon name="board" size={12} /> : null}
        {note.title}
        {note.locked && <span className="lock-badge" aria-label="locked">🔒</span>}
      </span>
    </div>
  );
}

/**
 * The folder's sticky grid. On desktop, click and hold a sticky to pick it up,
 * drag it to a new spot and let go; the order is saved (and synced) per folder.
 * Right-click opens its menu. On phones, holding opens the menu as before.
 */
function StickyGrid({ folderId, notes, onOpen, onMenu, onAdd }: { folderId: string; notes: Note[]; onOpen(n: Note): void; onMenu(n: Note): void; onAdd(): void }) {
  const prefs = usePrefs();
  const ordered = applyOrder(notes, prefs.stickyOrder?.[folderId]);
  const [drag, setDrag] = useState<{ id: string; order: string[]; x: number; y: number; ox: number; oy: number; w: number; h: number } | null>(null);
  const pending = useRef<{ id: string; x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const justDropped = useRef(false);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const p = pending.current;
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 6) {
        clearTimeout(p.timer);
        pending.current = null;
      }
      setDrag((d) => {
        if (!d) return d;
        // which sticky is under the pointer? move the dragged one to its place
        const under = document
          .elementsFromPoint(e.clientX, e.clientY)
          .find((el) => (el as HTMLElement).dataset?.stickyId && (el as HTMLElement).dataset.stickyId !== d.id) as HTMLElement | undefined;
        let order = d.order;
        if (under) {
          const target = order.indexOf(under.dataset.stickyId!);
          if (target >= 0) {
            order = order.filter((x) => x !== d.id);
            order.splice(target, 0, d.id);
          }
        }
        return { ...d, x: e.clientX, y: e.clientY, order };
      });
    };
    const up = () => {
      if (pending.current) {
        clearTimeout(pending.current.timer);
        pending.current = null;
      }
      setDrag((d) => {
        if (d) {
          justDropped.current = true;
          setTimeout(() => (justDropped.current = false), 50);
          void savePrefs({ stickyOrder: { ...(prefs.stickyOrder ?? {}), [folderId]: d.order } });
        }
        return null;
      });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, [folderId, prefs.stickyOrder]);

  function startPress(e: React.PointerEvent, n: Note) {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    const el = e.currentTarget as HTMLElement;
    const r = el.getBoundingClientRect();
    const x = e.clientX;
    const y = e.clientY;
    pending.current = {
      id: n.id, x, y,
      timer: setTimeout(() => {
        pending.current = null;
        setDrag({ id: n.id, order: ordered.map((o) => o.id), x, y, ox: x - r.left, oy: y - r.top, w: r.width, h: r.height });
      }, 220),
    };
  }

  const shown = drag ? (drag.order.map((id) => notes.find((n) => n.id === id)).filter(Boolean) as Note[]) : ordered;
  const dragged = drag && notes.find((n) => n.id === drag.id);
  return (
    <div className={`sticky-grid${drag ? ' dragging' : ''}`}>
      {shown.map((n) => (
        <Sticky
          key={n.id}
          note={n}
          mouseHold={false}
          onTap={() => !justDropped.current && onOpen(n)}
          onHold={() => onMenu(n)}
          extra={{
            'data-sticky-id': n.id,
            className: drag?.id === n.id ? 'placeholder' : undefined,
            onPointerDown: (e: React.PointerEvent) => startPress(e, n),
          }}
        />
      ))}
      <button className="sticky add" onClick={onAdd} aria-label="New note">
        <Icon name="plus" />
        <span>New note</span>
      </button>
      {drag &&
        dragged &&
        // drawn on <body> so it sits exactly under the cursor (screens have
        // transforms that would otherwise offset a fixed element)
        createPortal(
          <div className="sticky-float" style={{ left: drag.x - drag.ox, top: drag.y - drag.oy, width: drag.w, height: drag.h }}>
            <Sticky note={dragged} onTap={() => {}} onHold={() => {}} />
          </div>,
          document.body,
        )}
    </div>
  );
}

/** Up to 5 stickies above a chat: pinned first, then latest. */
function StickyStrip({ folderId, currentNoteId }: { folderId: string; currentNoteId?: string }) {
  const ui = useUi();
  const folders = useMyFolders() ?? [];
  const notes = useLiveQuery(() => db.notes.where('folder_id').equals(folderId).toArray(), [folderId]) ?? [];
  const activity = useNoteActivity(folderId);
  const menu = useNoteMenu();
  const list = sortNotes(notes.filter((n) => n.id !== currentNoteId), activity).slice(0, 5);
  if (list.length === 0) return null;
  return (
    <div className="sticky-strip">
      {list.map((n) => (
        <Sticky
          key={n.id}
          note={n}
          small
          onTap={() => (currentNoteId ? ui.replace({ name: 'note', id: n.id }) : ui.push({ name: 'note', id: n.id }))}
          onHold={() => menu(n, folders)}
        />
      ))}
    </div>
  );
}

function SyncDot() {
  const s = useSyncStatus();
  const label = !s.online ? `Offline · ${s.pending} waiting` : s.pending ? `Syncing ${s.pending}…` : 'Synced';
  return <span className={`sync-dot ${!s.online ? 'off' : s.pending ? 'busy' : 'ok'}`} title={label} aria-label={label} />;
}

// ---------------------------------------------------------------------------
// Home

export function HomeScreen() {
  const prefs = usePrefs();
  const folders = useMyFolders();
  const [q, setQ] = useState('');
  const main = folders?.find((f) => f.is_main);
  const home = folders?.find((f) => f.id === prefs.autoOpenFolderId) ?? main;
  const central = useLiveQuery(
    () => (home ? db.notes.where('folder_id').equals(home.id).filter((n) => n.is_central).first() : undefined),
    [home?.id],
  );

  return (
    <div className="screen">
      <header className="top">
        <div className="search-bar">
          <Icon name="search" size={18} />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search notes" enterKeyHint="search" />
          {q.trim() && (
            <button
              className="icon-btn small"
              aria-label="Pin this search"
              title="Pin this search"
              onClick={async () => {
                const err = await pinSearch(q);
                toast(err ?? `Pinned “${q.trim()}”`);
              }}
            >
              <Icon name="pin" size={16} />
            </button>
          )}
          {q && <button className="icon-btn small" aria-label="Clear search" onClick={() => setQ('')}><Icon name="close" size={16} /></button>}
        </div>
        <SyncDot />
        <BellButton />
        <NavButton />
      </header>
      <PinChips folders={folders ?? []} onSearch={setQ} />
      {!q.trim() && <TourBanner />}
      <InstallBanner />
      {q.trim() ? (
        <SearchPanel term={q} folders={folders ?? []} />
      ) : !folders || !main ? (
        <FirstSync />
      ) : (
        <Chat
          mode="home"
          folderId={(home ?? main).id}
          noteId={central?.id ?? null}
          thread="home"
          label={`Saves to ${(home ?? main).name} · tap + to make a folder, note, list or reminder`}
          folders={folders}
          empty={<HomeHelp />}
        />
      )}
    </div>
  );
}

/** Once, in a browser that can install Kitt: offer it (dismissing hides it for good). */
function InstallBanner() {
  const available = useSyncExternalStore(subscribeInstall, canInstall);
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem('installBanner') === 'no';
    } catch {
      return false;
    }
  });
  if (!available || hidden || isInstalled()) return null;
  const hide = () => {
    setHidden(true);
    try {
      localStorage.setItem('installBanner', 'no');
    } catch {
      /* fine */
    }
  };
  return (
    <div className="install-banner" role="status">
      <img src="/icon-192.png" alt="" width="32" height="32" />
      <span>Install Kitt for offline use and sharing from other apps.</span>
      <button className="btn primary small" onClick={() => void install().then(hide)}>Install</button>
      <button className="icon-btn small" aria-label="Not now" onClick={hide}>×</button>
    </div>
  );
}

function FirstSync() {
  const s = useSyncStatus();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSlow(true), 12_000);
    return () => clearTimeout(t);
  }, []);
  return (
    <div className="empty">
      <p>{s.online ? 'Getting your notes ready…' : 'You are offline. Your notes will appear after the first sync.'}</p>
      {s.lastError && <p className="muted">{s.lastError}</p>}
      {slow && s.online && (
        <p>
          <button className="btn" onClick={() => location.reload()}>Taking long? Retry</button>
        </p>
      )}
    </div>
  );
}

function HomeHelp() {
  return (
    <div className="help">
      <p><b>Jot anything down below and send it.</b> It’s saved in your main folder.</p>
      <p>Later, <b>search</b> a word and tap <b>Make a note</b>: every chat with that word is gathered in one place, and new ones join by themselves.</p>
      <p>Tap <b>+</b> to make a folder, a note, a checklist, a date or reminder, a whiteboard, or to add photos.</p>
      <p>Folders, Calendar, Links and Friends are along the bottom (on a computer, down the side).</p>
      <p><b>Hold</b> anything (a message, folder, note or event) for more options. On a computer, right-click it; click and hold to drag folders and pins into your own order.</p>
    </div>
  );
}

/** The typing shortcuts, for people who like them (and for texting Kitt). */
export function ShortcutsSection() {
  return (
    <section>
      <h4>Typing shortcuts</h4>
      <p className="muted small">Everything here also has a button. These are quicker if you like typing, and they’re how texting Kitt works.</p>
      <details className="shortcuts">
        <summary>Show the shortcuts</summary>
        <div className="help">
          <p>In the home chat, <b>line 1 says where</b>; the rest is what you’re saving.</p>
          <p><code>#ideas</code> new folder · <code>work #q1</code> folder inside work</p>
          <p><code>*shopping</code> new note in main · <code>work *plan</code> note in work</p>
          <p><code>ideas</code> on line 1 adds the rest to that folder · <code>work plan</code> adds to that note</p>
          <p>Lines starting with <code>-</code> make a checklist.</p>
          <p><code>@fri 7pm</code> adds a date · <code>@12/25 yearly remind</code> · <code>@tomorrow 8am daily for 5 days remind</code></p>
          <p>Inside a message, <code>#</code>, <code>*</code> or <code>@</code> after a space links a folder, note or day.</p>
          <p>Inside a note: <code>~</code> starts a new version; <code>&lt;</code> and <code>&gt;</code> move between versions; <code>+</code> adds to the bubble you picked.</p>
        </div>
      </details>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Search

function SearchPanel({ term, folders }: { term: string; folders: Folder[] }) {
  const ui = useUi();
  const [filters, setFilters] = useState<SearchFilters>({ type: 'all' });
  const [groups, setGroups] = useState<SearchGroup[] | null>(null);
  const [links, setLinks] = useState<SavedLink[]>([]);
  const version = useLiveQuery(() => db.entries.count(), []);
  useEffect(() => {
    let live = true;
    const t = setTimeout(() => {
      void search(db, term, filters).then((g) => live && setGroups(g));
      void searchLinks(db, term).then((l) => live && setLinks(filters.type === 'all' && !filters.folderId ? l : []));
    }, 120);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [term, filters, version]);

  const open = (n: Note, version?: string | null) =>
    n.is_central ? ui.push({ name: 'folder', id: n.folder_id, mode: 'chat' }) : ui.push({ name: 'note', id: n.id, version: version ?? undefined });

  const t = term.trim();
  const gatherNote = useLiveQuery(async () => (await db.notes.toArray()).find((n) => n.search_query?.toLowerCase() === t.toLowerCase()) ?? null, [t]);
  const count = (groups ?? []).reduce((n, g) => n + g.hits.reduce((m, h) => m + h.matches, 0), 0);
  return (
    <div className="search-panel">
      {t && (
        <div className="gather-card" data-tour="gather">
          <div>
            <b>{gatherNote ? `“${t}” has its own note` : `Make a note of “${t}”`}</b>
            <span>
              {gatherNote
                ? 'Every chat with the word is gathered there, and new ones join by themselves.'
                : 'Gathers every chat with this word (new ones join by themselves). Take out what you don’t need, and add details in its chat.'}
            </span>
          </div>
          <button
            className="btn primary small"
            onClick={async () => {
              const r = await makeGatheringNote(t);
              if (r.error) return toast(r.error);
              ui.push({ name: 'note', id: r.id! });
            }}
          >
            {gatherNote ? 'Open' : `Make a note${count ? ` (${count})` : ''}`}
          </button>
        </div>
      )}
      <div className="filters">
        <select value={filters.type} onChange={(e) => setFilters({ ...filters, type: e.target.value as SearchType })} aria-label="Type">
          <option value="all">Everything</option>
          <option value="titles">Note titles</option>
          <option value="text">Text bubbles</option>
          <option value="checklists">Checklists</option>
        </select>
        <select value={filters.folderId ?? ''} onChange={(e) => setFilters({ ...filters, folderId: e.target.value || null })} aria-label="Folder">
          <option value="">All folders</option>
          {folders.map((f) => ({ f, p: folderPath(f.id, folders).join(' › ') })).sort((a, b) => a.p.localeCompare(b.p)).map(({ f, p }) => (
            <option key={f.id} value={f.id}>{p}</option>
          ))}
        </select>
        <input type="date" aria-label="From" value={filters.from ?? ''} onChange={(e) => setFilters({ ...filters, from: e.target.value || null })} />
        <input type="date" aria-label="To" value={filters.to ?? ''} onChange={(e) => setFilters({ ...filters, to: e.target.value || null })} />
      </div>
      {groups && groups.length === 0 && links.length === 0 && <div className="empty"><p>No matches for “{term.trim()}”.</p></div>}
      {links.length > 0 && (
        <section className="result-group">
          <h4>Links</h4>
          {links.map((l) => (
            <button key={l.id} className="result" onClick={() => openSavedLink(l, ui)}>
              <div className="result-title">{l.title}</div>
              <div className="result-snippet">{l.url}</div>
            </button>
          ))}
        </section>
      )}
      {groups?.map((g) => (
        <section key={g.folder.id} className="result-group">
          <h4>{g.path.join(' › ')}</h4>
          {g.hits.map((h) => (
            <button key={h.note.id} className="result" onClick={() => open(h.note, h.versionId)}>
              <div className="result-title">
                {h.label}
                {h.matches > 1 && <span className="muted"> · {h.matches} matches</span>}
              </div>
              <div className="result-snippet">
                {h.snippet.slice(0, h.matchStart)}
                <mark>{h.snippet.slice(h.matchStart, h.matchStart + h.matchLength)}</mark>
                {h.snippet.slice(h.matchStart + h.matchLength)}
              </div>
            </button>
          ))}
        </section>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Folders tab

export function FoldersTab() {
  const ui = useUi();
  const folders = useMyFolders() ?? [];
  const activity = useFolderActivity();
  const menu = useFolderMenu();
  const prefs = usePrefs();
  const byActivity = folders
    .filter((f) => !f.parent_folder_id)
    .sort((a, b) => (activity?.get(b.id)?.at ?? '').localeCompare(activity?.get(a.id)?.at ?? ''));
  const saved = withOrder(byActivity, (f) => f.id, prefs.folderOrder?.top);
  // pinned ones stay first
  const top = [...saved.filter((f) => f.pinned), ...saved.filter((f) => !f.pinned)];
  const drag = useMouseReorder('folders', top, (f) => f.id, (ids) => void savePrefs({ folderOrder: { ...prefs.folderOrder, top: ids } }));

  async function add() {
    const name = await ui.prompt('New folder', '', 'Create');
    if (name === null) return;
    const err = await createFolder(name, null);
    if (err) toast(err);
  }

  return (
    <div className="screen">
      <header className="top">
        <h1>Folders</h1>
        <SyncDot />
        <button className="btn small primary" data-tour="new-folder" onClick={add}>+ New folder</button>
        <NavButton />
      </header>
      <div className="scroll">
        <div className={`folder-grid${drag.dragId ? ' dragging' : ''}`}>
          {drag.shown.map((f) => (
            <FolderTile
              key={f.id}
              name={f.name}
              color={f.color}
              glyph={f.avatar}
              shared={f.shared}
              pinned={f.pinned}
              locked={f.locked}
              onTap={() => !drag.justDropped() && ui.push({ name: 'folder', id: f.id })}
              onHold={() => menu(f, folders)}
              extra={drag.props(f.id)}
              lifted={drag.dragId === f.id}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// A folder: sticky-note grid, or its central note's chat (switch at the top)

type FolderMode = 'notes' | 'chat';
const MODE_KEY = 'folderMode';
const readMode = (): FolderMode => {
  try {
    return localStorage.getItem(MODE_KEY) === 'chat' ? 'chat' : 'notes';
  } catch {
    return 'notes';
  }
};

export function FolderScreen({ id, mode: startMode }: { id: string; mode?: FolderMode }) {
  const ui = useUi();
  const folders = useMyFolders() ?? [];
  const folder = folders.find((f) => f.id === id);
  const folderMenu = useFolderMenu();
  const noteMenu = useNoteMenu();
  const notes = useLiveQuery(() => db.notes.where('folder_id').equals(id).toArray(), [id]) ?? [];
  const activity = useNoteActivity(id);
  const [mode, setModeState] = useState<FolderMode>(() => startMode ?? readMode());
  const setMode = (m: FolderMode) => {
    setModeState(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* private mode: fine */
    }
  };
  const central = notes.find((n) => n.is_central);
  const subPrefs = usePrefs();
  const subsSaved = withOrder(folders.filter((f) => f.parent_folder_id === id).sort((a, b) => a.name.localeCompare(b.name)), (f) => f.id, subPrefs.folderOrder?.[id]);
  const subs = [...subsSaved.filter((f) => f.pinned), ...subsSaved.filter((f) => !f.pinned)];
  const subDrag = useMouseReorder(`sub-${id}`, subs, (f) => f.id, (ids) => void savePrefs({ folderOrder: { ...subPrefs.folderOrder, [id]: ids } }));
  const stickies = sortNotes(notes, activity);

  if (!folder) {
    return (
      <div className="screen">
        <header className="top"><button className="icon-btn" aria-label="Back" onClick={ui.back}><Icon name="back" /></button><h1>Not found</h1><NavButton /></header>
        <div className="empty"><p>This folder was deleted or hasn’t synced to this device yet.</p></div>
      </div>
    );
  }
  const path = folderPath(id, folders);
  const ancestors: Folder[] = [];
  for (let f = folder.parent_folder_id ? folders.find((x) => x.id === folder.parent_folder_id) : undefined; f; f = f.parent_folder_id ? folders.find((x) => x.id === f!.parent_folder_id) : undefined) ancestors.unshift(f);

  async function newNote() {
    const title = await ui.prompt('New note', '', 'Create');
    if (title === null) return;
    const r = await createNote(id, title);
    if (r.error) toast(r.error);
    else if (r.id) ui.push({ name: 'note', id: r.id });
  }
  async function newSub() {
    const name = await ui.prompt(`New folder inside ${folder!.name}`, '', 'Create');
    if (name === null) return;
    const err = await createFolder(name, id);
    if (err) toast(err);
  }

  return (
    <div className="screen">
      <header className="top">
        <button className="icon-btn" aria-label="Back" onClick={ui.back}><Icon name="back" /></button>
        <FolderAvatar folder={folder} size={32} />
        <div className="title-block">
          <div className="crumbs">
            {ancestors.map((a) => (
              <button key={a.id} className="crumb" onClick={() => ui.push({ name: 'folder', id: a.id })}>{a.name} ›</button>
            ))}
          </div>
          <h1>{folder.name}</h1>
        </div>
        <SyncDot />
        <button className="icon-btn" aria-label="Folder options" onClick={() => folderMenu(folder, folders)}><Icon name="more" /></button>
        <NavButton />
      </header>
      <div className="mode-switch" role="tablist">
        <span className="mode-thumb" data-mode={mode} />
        <button role="tab" aria-selected={mode === 'notes'} className={mode === 'notes' ? 'on' : ''} onClick={() => setMode('notes')}>
          <Icon name="grid" size={16} /> Notes
        </button>
        <button role="tab" aria-selected={mode === 'chat'} className={mode === 'chat' ? 'on' : ''} onClick={() => setMode('chat')}>
          <Icon name="chat" size={16} /> Chat
        </button>
      </div>

      {mode === 'notes' ? (
        <div className="folder-grid-view" key="notes">
          <div className="subfolder-row">
            {subDrag.shown.map((f) => (
              <SubfolderChip
                key={f.id}
                folder={f}
                onTap={() => !subDrag.justDropped() && ui.push({ name: 'folder', id: f.id })}
                onHold={() => folderMenu(f, folders)}
                extra={subDrag.props(f.id)}
                lifted={subDrag.dragId === f.id}
              />
            ))}
            <button className="subfolder-chip add" onClick={newSub} aria-label="New sub-folder">
              <Icon name="plus" size={16} /> New folder
            </button>
          </div>
          <StickyGrid
            folderId={id}
            notes={stickies}
            onOpen={(n) => ui.push({ name: 'note', id: n.id })}
            onMenu={(n) => noteMenu(n, folders)}
            onAdd={newNote}
          />
          {stickies.length === 0 && <p className="muted small center">No notes yet. Tap <b>New note</b> to add one, or switch to Chat to write in this folder.</p>}
        </div>
      ) : (
        <div className="folder-chat-view" key="chat">
          <StickyStrip folderId={id} />
          <Chat
            mode="folder"
            folderId={id}
            noteId={central?.id ?? null}
            thread={central ? `n:${central.id}` : `f:${id}`}
            label={`Adding to: ${path[path.length - 1]} (central)`}
            placeholder={`Add to ${path[path.length - 1]}`}
            folders={folders}
            empty={<div className="empty small"><p>Type below to add to this folder’s central note.</p></div>}
          />
        </div>
      )}
      {mode === 'notes' && <BottomBar always />}
    </div>
  );
}

function SubfolderChip({ folder, onTap, onHold, extra, lifted }: { folder: Folder; onTap(): void; onHold(): void; extra?: Record<string, unknown>; lifted?: boolean }) {
  const hold = useHold(onHold, onTap);
  return (
    <div className={`subfolder-chip${lifted ? ' lifted' : ''}`} role="button" tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && onTap()} {...hold} {...extra}>
      <span className="chip-avatar" style={{ background: folder.color, color: inkOn(folder.color) }}>{folder.avatar || folder.name.charAt(0).toUpperCase()}</span>
      {folder.name}
    </div>
  );
}

// ---------------------------------------------------------------------------
// A chat note

export function NoteScreen({ id, version: openVersion }: { id: string; version?: string }) {
  const ui = useUi();
  const folders = useMyFolders() ?? [];
  const note = useLiveQuery(() => db.notes.get(id), [id]);
  const versions = useLiveQuery(
    async () => (await db.note_versions.where('note_id').equals(id).toArray()).sort((a, b) => a.version_number - b.version_number),
    [id],
  );
  // null = the current version (follows a new version as soon as it is made)
  const [picked, setPicked] = useState<string | null>(openVersion ?? null);
  const menu = useNoteMenu();
  // desktop: Ctrl+[ and Ctrl+] (Cmd on Mac) move between versions
  const goRef = useRef<(step: number) => void>(() => {});
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || (e.key !== '[' && e.key !== ']')) return;
      e.preventDefault();
      goRef.current(e.key === '[' ? -1 : 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  if (note === undefined) {
    return (
      <div className="screen">
        <header className="top"><button className="icon-btn" aria-label="Back" onClick={ui.back}><Icon name="back" /></button><h1>Note</h1><NavButton /></header>
        <div className="empty"><p>This note was deleted or hasn’t synced to this device yet.</p></div>
      </div>
    );
  }
  if (note.type === 'whiteboard') return <WhiteboardScreen note={note} menu={() => menu(note, folders, () => ui.back())} />;
  const folder = folders.find((f) => f.id === note.folder_id);
  const list = versions ?? [];
  const shown = list.find((v) => v.id === picked) ?? list.find((v) => v.is_current) ?? list[list.length - 1];
  const pos = shown ? versionPosition(list, shown.id) : { index: 1, count: 1 };
  const go = (step: number) => {
    const next = list[pos.index - 1 + step];
    if (next) setPicked(next.is_current ? null : next.id);
  };
  const canVersion = !note.is_central && note.type === 'chat';
  goRef.current = go;

  async function startVersion() {
    if (!shown) return;
    const make = async (copy: boolean) => {
      const r = await newVersion(note!.id, copy ? shown.id : null);
      if (typeof r === 'string') return toast(r);
      setPicked(null);
      toast(`Started v${list.length + 1}${copy ? ` as a copy of v${pos.index}` : ''}`);
    };
    ui.actions(`New version of “${note!.title}”`, [
      { label: 'Start blank', run: () => make(false) },
      { label: `Copy v${pos.index}`, hint: 'Bubbles, lists, photos and videos', run: () => make(true) },
    ]);
  }

  const versionActions: SheetAction[] =
    canVersion && list.length > 1 && shown
      ? [
          {
            label: 'Choose version',
            run: () =>
              ui.actions('Choose version', [...list].reverse().map((v) => {
                const p = versionPosition(list, v.id);
                return {
                  label: `v${p.index}${v.is_current ? ' (newest)' : ''}${v.id === shown.id ? ' · showing' : ''}`,
                  hint: `Started ${timeLabel(v.created_at)}`,
                  run: () => setPicked(v.is_current ? null : v.id),
                };
              })),
          },
          {
            label: `Delete v${pos.index} only`,
            danger: true,
            run: async () => {
              if (!(await ui.confirm(`Version ${pos.index} of “${note.title}” and its bubbles, photos and videos will be deleted permanently. The other versions stay.`, 'Delete version'))) return;
              const err = await deleteVersion(shown.id);
              if (err) return toast(err);
              setPicked(null);
            },
          },
        ]
      : [];

  return (
    <div className="screen">
      <header className="top">
        <button className="icon-btn" aria-label="Back" onClick={ui.back}><Icon name="back" /></button>
        <div className="title-block">
          <div className="crumbs">
            {folder && <button className="crumb" onClick={() => ui.push({ name: 'folder', id: folder.id })}>{folderPath(folder.id, folders).join(' › ')} ›</button>}
          </div>
          <h1>{note.title ?? 'central'}{note.locked && <span className="lock-badge" aria-label="locked" title="Locked">🔒</span>}</h1>
        </div>
        <SyncDot />
        {canVersion && (
          <button className="icon-btn" aria-label="New version" title="New version" onClick={startVersion}><Icon name="layers" /></button>
        )}
        {!note.is_central && (
          <button className="icon-btn" aria-label="Note options" onClick={() => menu(note, folders, () => ui.back(), versionActions)}><Icon name="more" /></button>
        )}
        <NavButton />
      </header>
      {canVersion && pos.count > 1 && (
        <div className={`version-bar${shown && !shown.is_current ? ' old' : ''}`} role="group" aria-label="Versions">
          <button className="ver-arrow" aria-label="Older version" title="Older version (Ctrl+[)" disabled={pos.index <= 1} onClick={() => go(-1)}>
            <Icon name="back" size={18} />
          </button>
          <button className="ver-label" onClick={() => versionActions[0]?.run()} title="Choose version">
            Version {pos.index} of {pos.count}
          </button>
          <button className="ver-arrow flip-x" aria-label="Newer version" title="Newer version (Ctrl+])" disabled={pos.index >= pos.count} onClick={() => go(1)}>
            <Icon name="back" size={18} />
          </button>
          {shown && !shown.is_current ? (
            <>
              <span className="ver-note">older version</span>
              <button className="ver-newest" onClick={() => setPicked(null)}>Go to newest</button>
            </>
          ) : (
            <span className="ver-note">newest</span>
          )}
        </div>
      )}
      <StickyStrip folderId={note.folder_id} currentNoteId={note.id} />
      <Chat
        mode="note"
        header={<Backlinks noteId={note.id} folders={folders} />}
        folderId={note.folder_id}
        noteId={note.id}
        versionId={shown?.id ?? null}
        thread={`n:${note.id}`}
        label={`Adding to: ${note.title ?? 'central'}${pos.count > 1 ? ` (v${pos.index})` : ''}`}
        placeholder={`Add to ${note.title ?? 'central'}${pos.count > 1 ? ` · v${pos.index}` : ''}`}
        folders={folders}
        empty={
          <div className="empty small">
            <p>{pos.count > 1 ? `v${pos.index} is empty. Type below to fill it.` : 'Empty note. Type below — Enter sends, the ⇄ button flips sides.'}</p>
          </div>
        }
      />
    </div>
  );
}

/** "Linked from": bubbles in other notes that link to this one. */
function Backlinks({ noteId, folders }: { noteId: string; folders: Folder[] }) {
  const ui = useUi();
  const from = useLiveQuery(async () => {
    const entries = await db.entries.where('note_links').equals(noteId).toArray();
    const versions = await db.note_versions.bulkGet([...new Set(entries.map((e) => e.version_id))]);
    const notes = await db.notes.bulkGet([...new Set(versions.filter(Boolean).map((v) => v!.note_id))]);
    return notes.filter((n): n is Note => !!n && n.id !== noteId);
  }, [noteId]);
  if (!from?.length) return null;
  return (
    <div className="backlinks">
      <span className="muted">Linked from</span>
      {from.map((n) => {
        const f = folders.find((x) => x.id === n.folder_id);
        return (
          <button
            key={n.id}
            className="link-chip note"
            style={{ '--chip': f?.color } as React.CSSProperties}
            onClick={() => (n.is_central ? ui.push({ name: 'folder', id: n.folder_id, mode: 'chat' }) : ui.push({ name: 'note', id: n.id }))}
          >
            {n.is_central ? `#${f?.name ?? ''}` : `*${n.title}`}
          </button>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Settings

const ACCENTS = ['#5aa9e6', '#4f8ef7', '#3bb39e', '#8f7ae6', '#e07aa3', '#e59a4f'];

function SoundsSection() {
  const prefs = usePrefs();
  const snd = { ...DEFAULT_SOUNDS, ...(prefs.sounds ?? {}) };
  const set = (patch: Partial<SoundPrefs>) => void savePrefs({ sounds: { ...(prefs.sounds ?? {}), ...patch } });
  const fileFor = useRef<'send' | 'receive'>('send');
  const input = useRef<HTMLInputElement>(null);
  const row = (ev: 'send' | 'receive' | 'tap', label: string) => {
    const value = snd[ev];
    const file = ev === 'send' ? snd.customSend : ev === 'receive' ? snd.customReceive : null;
    return (
      <div className="sound-row">
        <span>{label}</span>
        <select
          className="field-sm"
          value={value}
          onChange={(e) => {
            const v = e.target.value;
            if (v === 'pick') {
              fileFor.current = ev as 'send' | 'receive';
              input.current?.click();
              return;
            }
            set({ [ev]: v } as Partial<SoundPrefs>);
            previewSound(v as SoundName, file);
          }}
        >
          {SOUND_CHOICES[ev].map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          {ev !== 'tap' && file && <option value="custom">My sound</option>}
          {ev !== 'tap' && <option value="pick">Choose my own sound…</option>}
        </select>
        <button className="icon-btn small" aria-label={`Play the ${label.toLowerCase()} sound`} onClick={() => previewSound(value as SoundName, file)}>▶</button>
      </div>
    );
  };
  return (
    <section>
      <h4>Sounds</h4>
      <label className="toggle-row"><input type="checkbox" checked={snd.texting} onChange={(e) => set({ texting: e.target.checked })} /> Texting sounds (sending and receiving)</label>
      {snd.texting && (
        <>
          {row('send', 'Sending')}
          {row('receive', 'Receiving')}
        </>
      )}
      <label className="toggle-row"><input type="checkbox" checked={snd.buttons} onChange={(e) => set({ buttons: e.target.checked })} /> Button sounds</label>
      {snd.buttons && row('tap', 'Buttons')}
      <div className="range-row">
        <span>Volume</span>
        <input type="range" min={0} max={100} step={5} value={snd.volume} aria-label="Sound volume" onChange={(e) => set({ volume: Number(e.target.value) })} onPointerUp={() => previewSound(snd.receive === 'custom' ? 'chime' : snd.receive, null, snd.volume)} />
      </div>
      <input
        ref={input}
        type="file"
        accept="audio/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (!f) return;
          if (f.size > 300_000) return toast('Pick a shorter sound (under 300 KB, a second or two).');
          const r = new FileReader();
          r.onload = () => {
            const url = String(r.result);
            const ev = fileFor.current;
            set(ev === 'send' ? { send: 'custom', customSend: url } : { receive: 'custom', customReceive: url });
            previewSound('custom', url);
          };
          r.readAsDataURL(f);
        }}
      />
      <p className="muted small">Notifications use your phone’s own notification sound; phones don’t let web apps pick it.</p>
    </section>
  );
}

/** Shrinks a photo to a small JPEG (about 100–300 KB) so it can be saved with your settings. */
async function shrinkPicture(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, bad) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => bad(new Error('That file isn’t a picture Kitt can read.'));
      i.src = url;
    });
    const scale = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
    for (const q of [0.72, 0.6, 0.45]) {
      const d = c.toDataURL('image/jpeg', q);
      if (d.length < 420_000) return d;
    }
    return c.toDataURL('image/jpeg', 0.35);
  } finally {
    URL.revokeObjectURL(url);
  }
}

function ChatPicture({ image, fade, set }: { image: string | null; fade: number; set: (p: Prefs) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <div className="bg-image-row">
        {image && <span className="bg-thumb" style={{ backgroundImage: `url("${image}")` }} />}
        <input
          ref={input}
          type="file"
          accept="image/*"
          hidden
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            setBusy(true);
            try {
              set({ bgImage: await shrinkPicture(f) });
            } catch (err) {
              toast(err instanceof Error ? err.message : 'That picture didn’t work.');
            } finally {
              setBusy(false);
            }
          }}
        />
        <button className="btn" disabled={busy} onClick={() => input.current?.click()}>{busy ? 'Preparing…' : image ? 'Change picture' : 'Choose a picture'}</button>
        {image && <button className="btn" onClick={() => set({ bgImage: null })}>Remove</button>}
      </div>
      {image && (
        <div className="range-row">
          <span>Fade</span>
          <input type="range" min={0} max={90} step={5} value={fade} aria-label="How faded the picture is" onChange={(e) => set({ bgFade: Number(e.target.value) })} />
          <span className="muted">{fade}%</span>
        </div>
      )}
    </>
  );
}

function ChangePassword({ onDone }: { onDone(): void }) {
  const [pw, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  return (
    <form
      className="sheet-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (pw.length < 8) return setMsg('Use at least 8 characters.');
        if (pw !== again) return setMsg('The two passwords don’t match.');
        try {
          await backend.setPassword(pw);
          toast('Password changed.');
          onDone();
        } catch (err) {
          setMsg((err as Error).message);
        }
      }}
    >
      <input className="field" type="password" autoComplete="new-password" placeholder="New password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
      <input className="field" type="password" autoComplete="new-password" placeholder="New password again" value={again} onChange={(e) => setAgain(e.target.value)} />
      {msg && <p className="hint">{msg}</p>}
      <div className="row-buttons">
        <button type="button" className="btn" onClick={onDone}>Cancel</button>
        <button className="btn primary">Save</button>
      </div>
    </form>
  );
}

/** Install Kitt as an app (or how to, on iPhone). */
function InstallSection() {
  const available = useSyncExternalStore(subscribeInstall, canInstall);
  if (isInstalled()) return null;
  return (
    <section>
      <h4>Install Kitt</h4>
      {available ? (
        <>
          <p className="muted small">Kitt opens like a normal app, works offline, and shows up in your share menu.</p>
          <button className="btn primary" onClick={() => void install()}>Install</button>
        </>
      ) : isIphone() ? (
        <p className="muted small">In Safari, tap Share, then “Add to Home Screen”. Kitt then opens like an app and can send reminders.</p>
      ) : (
        <p className="muted small">Use your browser's menu: “Install app” or “Add to Home screen”.</p>
      )}
    </section>
  );
}

export function SettingsScreen() {
  const ui = useUi();
  const prefs = usePrefs();
  const folders = useMyFolders() ?? [];
  const status = useSyncStatus();
  const profile = useLiveQuery(() => db.profiles.get(currentUser() ?? ''), []);
  const [persisted, setPersisted] = useState<boolean | null>(null);
  useEffect(() => {
    navigator.storage?.persisted?.().then(setPersisted);
  }, []);
  const set = async (patch: Parameters<typeof savePrefs>[0]) => {
    const err = await savePrefs(patch);
    if (err) toast(err);
  };

  return (
    <div className="screen">
      <header className="top"><h1>Settings</h1><NavButton /></header>
      <div className="settings">
        <InstallSection />
        <section>
          <h4>Appearance</h4>
          <div className="seg">
            {(['system', 'light', 'dark'] as const).map((t) => (
              <button key={t} className={prefs.theme === t ? 'on' : ''} onClick={() => set({ theme: t })}>{t[0].toUpperCase() + t.slice(1)}</button>
            ))}
          </div>
          <label className="setting-label">Text size</label>
          <div className="seg">
            {([['small', 'Small'], ['normal', 'Normal'], ['large', 'Large'], ['xl', 'Extra large']] as const).map(([k, l]) => (
              <button key={k} className={prefs.textSize === k ? 'on' : ''} onClick={() => set({ textSize: k })}>{l}</button>
            ))}
          </div>
          <label className="setting-label">Highlight colour</label>
          <div className="swatches">
            {ACCENTS.map((c) => (
              <button key={c} className={`swatch${prefs.accent === c ? ' on' : ''}`} style={{ background: c }} aria-label={`Highlight ${c}`} onClick={() => set({ accent: c })} />
            ))}
            <label className={`color-pick${ACCENTS.includes(prefs.accent) ? '' : ' on'}`} style={ACCENTS.includes(prefs.accent) ? undefined : { background: prefs.accent }} title="Any colour">
              {ACCENTS.includes(prefs.accent) && '+'}
              <input type="color" aria-label="Any highlight colour" value={prefs.accent} onChange={(e) => set({ accent: e.target.value })} />
            </label>
          </div>
          <label className="setting-label">Background</label>
          <div className="seg">
            {(['gray', 'slate', 'warm'] as const).map((b) => (
              <button key={b} className={prefs.base === b && !prefs.bgColor ? 'on' : ''} onClick={() => set({ base: b, bgColor: null })}>{b[0].toUpperCase() + b.slice(1)}</button>
            ))}
          </div>
          <div className="swatches" style={{ marginTop: 8 }}>
            <label className={`color-pick${prefs.bgColor ? ' on' : ''}`} style={prefs.bgColor ? { background: prefs.bgColor } : undefined} title="Any colour">
              {!prefs.bgColor && '+'}
              <input type="color" aria-label="Any background colour" value={prefs.bgColor ?? '#f2f3f5'} onChange={(e) => set({ bgColor: e.target.value })} />
            </label>
            <span className="muted small">{prefs.bgColor ? 'Your own colour' : 'Or pick any colour'}</span>
          </div>
          <label className="setting-label">Chat background picture</label>
          <ChatPicture image={prefs.bgImage} fade={prefs.bgFade} set={set} />
        </section>

        <section>
          <h4>Home chat</h4>
          <label className="setting-label" htmlFor="autoopen">Folder shown on the home screen</label>
          <select id="autoopen" className="field" value={prefs.autoOpenFolderId ?? ''} onChange={(e) => set({ autoOpenFolderId: e.target.value || null })}>
            <option value="">main (default)</option>
            {folders.filter((f) => !f.is_main).map((f) => ({ f, p: folderPath(f.id, folders).join(' › ') })).sort((a, b) => a.p.localeCompare(b.p)).map(({ f, p }) => (
              <option key={f.id} value={f.id}>{p}</option>
            ))}
          </select>
        </section>

        <SoundsSection />
        <TutorialSection />
        <ShortcutsSection />
        <StorageSection />
        <NotificationSettings />
        <BackupSection />

        <section>
          <h4>Sync and storage</h4>
          <p className="setting-row">Status: <b>{!status.online ? 'Offline' : status.syncing ? 'Syncing…' : 'Online'}</b>{status.pending ? ` · ${status.pending} change${status.pending === 1 ? '' : 's'} waiting` : ''}</p>
          {status.lastSyncAt && <p className="setting-row muted">Last sync {timeLabel(status.lastSyncAt)}</p>}
          {status.lastError && <p className="setting-row muted">{status.lastError}</p>}
          <p className="setting-row">
            Keep data on this device: <b>{persisted === null ? 'unknown' : persisted ? 'on' : 'not yet granted'}</b>
          </p>
          <div className="row-buttons left">
            <button className="btn" onClick={() => sync.kick(0)}>Sync now</button>
            {!persisted && <button className="btn" onClick={async () => setPersisted(await requestPersistence())}>Ask to keep data</button>}
          </div>
        </section>

        <LockSettings />

        <section>
          <h4>Account</h4>
          <p className="setting-row">{profile ? <>Signed in as <b>@{profile.username}</b> · friends see you as <b>{profile.display_name || profile.username}</b></> : 'Signed in'}</p>
          <div className="row-buttons left">
            {profile && (
              <button
                className="btn"
                onClick={async () => {
                  const n = await ui.prompt('Your name (what friends see)', profile.display_name || '', 'Save');
                  if (n === null || !n.trim() || n.trim() === profile.display_name) return;
                  try {
                    await backend.setDisplayName(n.trim().slice(0, 40));
                    await db.profiles.update(profile.id, { display_name: n.trim().slice(0, 40) });
                    sync.kick(0);
                    toast('Name changed.');
                  } catch (err) {
                    toast((err as Error).message);
                  }
                }}
              >
                Change your name
              </button>
            )}
            <button
              className="btn"
              onClick={() =>
                ui.show(
                  <Sheet title="Change password" onClose={ui.close}>
                    <ChangePassword onDone={ui.close} />
                  </Sheet>,
                )
              }
            >
              Change password
            </button>
            <button
              className="btn danger"
              onClick={async () => {
                const warn = status.pending ? ` ${status.pending} change${status.pending === 1 ? ' has' : 's have'} not synced yet and will be lost.` : '';
                if (!(await ui.confirm(`Sign out and remove your notes from this device? They stay safe on the server.${warn}`, 'Sign out'))) return;
                await backend.signOut();
                await endSession();
                location.reload();
              }}
            >
              Sign out
            </button>
          </div>
        </section>
        <p className="muted small center">Kitt</p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Backups: "Back up now" (everything, originals included) and the weekly server backup

function BackupSection() {
  const [busy, setBusy] = useState(false);
  const [, bump] = useState(0);
  const [server, setServer] = useState<{ dbBytes: number } | null>(null);
  useEffect(() => {
    backend.serverStatus().then(setServer, () => setServer(null));
  }, []);
  const DB_LIMIT = 500 * 1024 ** 2;
  const dbPct = server ? server.dbBytes / DB_LIMIT : 0;
  let last: string | null = null;
  try {
    last = localStorage.getItem('lastBackupAt');
  } catch {
    /* private mode */
  }
  const days = last ? (Date.now() - new Date(last).getTime()) / 86_400_000 : Infinity;
  return (
    <section>
      <h4>Backups</h4>
      <p className="setting-row">
        Back up now saves every folder, note and photo/video (full quality) to a zip on this device.
      </p>
      <p className={`setting-row${days > 30 ? ' warn' : ' muted'}`}>
        {last ? `Last backup from this device: ${timeLabel(last)}${days > 30 ? ' — over a month ago' : ''}` : 'No backup from this device yet.'}
      </p>
      <div className="row-buttons left">
        <button
          className="btn"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              await exportZip({ kind: 'all' });
            } catch (e) {
              toast(`Backup failed: ${(e as Error).message}`);
            } finally {
              setBusy(false);
              bump((n) => n + 1);
            }
          }}
        >
          {busy ? 'Backing up…' : 'Back up now'}
        </button>
      </div>
      {server && (
        <>
          <p className={`setting-row${dbPct >= 0.8 ? ' warn' : ''}`}>
            Database: <b>{formatBytes(server.dbBytes)}</b> of 500 MB ({Math.round(dbPct * 100)}%)
            {dbPct >= 1 ? ' — full: new notes may stop saving' : dbPct >= 0.8 ? ' — nearly full' : ''}
          </p>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Storage: meter, limits, quality, regenerate

function StorageSection() {
  const prefs = usePrefs();
  const status = useMediaStatus();
  const [server, setServer] = useState<{ originals: number; display: number; files: number } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const waiting = useLiveQuery(async () => {
    const jobs = await db.media_jobs.toArray();
    const rows = await db.media.bulkGet(jobs.map((j) => j.media_id));
    return rows.reduce((n, m) => n + (m && m.status !== 'ready' ? m.size_bytes : 0), 0);
  }, []);
  const mine = useLiveQuery(async () => {
    const me = currentUser();
    return me ? db.media.where('uploader_id').equals(me).filter((m) => m.status === 'ready').primaryKeys() : [];
  }, []);
  useEffect(() => {
    backend.myStorage().then(setServer, (e) => setErr(navigator.onLine ? (e as Error).message : 'Connect to see your storage.'));
  }, [status.working]);

  const set = async (patch: Parameters<typeof savePrefs>[0]) => {
    const e = await savePrefs(patch);
    if (e) toast(e);
  };
  const budget = prefs.storageBudgetGb * 1024 ** 3;
  const used = (server?.originals ?? 0) + (server?.display ?? 0);
  const pct = budget ? used / budget : 0;
  const level = pct >= 1 ? 'over' : pct >= 0.8 ? 'near' : 'ok';
  const w = (n: number) => `${Math.min(100, (n / Math.max(budget, used, 1)) * 100)}%`;

  return (
    <section>
      <h4>Photos and videos</h4>
      <div className="meter" aria-label="Storage used">
        <span className="meter-orig" style={{ width: w(server?.originals ?? 0) }} />
        <span className="meter-disp" style={{ width: w(server?.display ?? 0) }} />
      </div>
      <div className="meter-legend">
        <span><i className="dot-orig" /> Originals {formatBytes(server?.originals ?? 0)}</span>
        <span><i className="dot-disp" /> Display copies {formatBytes(server?.display ?? 0)}</span>
      </div>
      <p className={`setting-row meter-total ${level}`}>
        {server ? `${formatBytes(used)} of ${prefs.storageBudgetGb} GB used (${server.files} item${server.files === 1 ? '' : 's'})` : err ?? 'Checking…'}
        {level === 'near' && ' · getting close to your budget'}
        {level === 'over' && ' · over your budget — the next GB costs about $0.015 a month'}
      </p>
      {(waiting ?? 0) > 0 && <p className="setting-row muted">{formatBytes(waiting ?? 0)} waiting to upload</p>}
      <UploadQueue />

      <label className="setting-label" htmlFor="budget">Storage budget (warns at 80%)</label>
      <select id="budget" className="field" value={prefs.storageBudgetGb} onChange={(e) => set({ storageBudgetGb: Number(e.target.value) })}>
        {[5, 10, 25, 50, 100, 250].map((g) => <option key={g} value={g}>{g} GB{g === 10 ? ' (free tier)' : ''}</option>)}
      </select>
      <label className="setting-label" htmlFor="limit">Largest single upload</label>
      <select id="limit" className="field" value={prefs.uploadLimitMb} onChange={(e) => set({ uploadLimitMb: Number(e.target.value) })}>
        {[25, 100, 250, 500, 1000, 2000].map((m) => <option key={m} value={m}>{m >= 1000 ? `${m / 1000} GB` : `${m} MB`}</option>)}
      </select>
      <label className="setting-label">Display copy quality</label>
      <div className="seg">
        {(['standard', 'high'] as const).map((q) => (
          <button key={q} className={prefs.imageQuality === q ? 'on' : ''} onClick={() => set({ imageQuality: q })}>
            {q === 'standard' ? 'Standard' : 'High'}
          </button>
        ))}
      </div>
      <p className="setting-row muted small">Originals are always kept untouched. Display copies are the smaller versions shown in chats.</p>
      <div className="row-buttons left">
        <button
          className="btn"
          disabled={!mine?.length || status.working > 0}
          onClick={async () => {
            await media.regenerate(mine as string[]);
            toast(`Making new display copies for ${mine!.length} item${mine!.length === 1 ? '' : 's'}…`);
          }}
        >
          {status.working > 0 ? `Working on ${status.working}…` : 'Regenerate display copies'}
        </button>
      </div>
    </section>
  );
}

/** What each photo/video in the background queue is doing (and why it's stuck). */
function UploadQueue() {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, []);
  const rows = useLiveQuery(async () => {
    const jobs = await db.media_jobs.toArray();
    const media = await db.media.bulkGet(jobs.map((j) => j.media_id));
    return jobs.map((j, i) => ({ j, m: media[i] }));
  }, []);
  if (!rows?.length) return null;
  const stageLabel = { process: 'Preparing', upload: 'Uploading', regenerate: 'Regenerating', copy: 'Copying' } as const;
  return (
    <div className="queue">
      <div className="queue-head">
        <span>Upload queue ({rows.length})</span>
        <button className="btn small" onClick={() => media.retryNow()}>Retry now</button>
      </div>
      {rows.map(({ j, m }) => {
        const wait = Math.max(0, Math.round((j.nextAt - Date.now()) / 1000));
        return (
          <div key={j.media_id} className="queue-row">
            <div>
              <b>{m?.type === 'video' ? 'Video' : 'Photo'}</b> {m ? formatBytes(m.size_bytes) : ''} · {stageLabel[j.stage]}
              {j.attempts > 0 && ` · try ${j.attempts + 1}${wait ? ` in ${wait}s` : ''}`}
            </div>
            {j.error && <div className="queue-error">{j.error}</div>}
          </div>
        );
      })}
    </div>
  );
}
