import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { currentUser, media, setPrefsCache, sync } from '../lib/app';
import { db } from '../lib/db';
import type { FolderMember, Prefs } from '../shared/types';
import { loadViewFolders, type ViewFolder } from '../lib/folders';

export const DEFAULT_PREFS: Required<Prefs> = {
  theme: 'system', accent: '#5aa9e6', base: 'gray', autoOpenFolderId: null,
  uploadLimitMb: 500, imageQuality: 'standard', storageBudgetGb: 10, stickyOrder: {}, pins: [],
  notify: {}, timezone: '', tutorialSeen: false, folderOrder: {},
  textSize: 'normal', bgColor: null, bgImage: null, bgFade: 35, sounds: {}, nicknames: {},
};

/** How to call someone: my nickname for them, else the name they chose, else their username. */
export function useNameOf() {
  const nick = usePrefs().nicknames;
  return (id: string | null | undefined, displayName?: string | null, username?: string | null) =>
    (id && nick[id]?.trim()) || displayName || username || 'Someone';
}

export function usePrefs(): Required<Prefs> {
  const s = useLiveQuery(() => {
    const id = currentUser();
    return id ? db.settings.get(id) : undefined;
  }, []);
  const prefs = { ...DEFAULT_PREFS, ...(s?.prefs ?? {}) } as Required<Prefs>;
  setPrefsCache(prefs);
  return prefs;
}

export function useMediaStatus() {
  return useSyncExternalStore(media.subscribe, media.getStatus);
}

export function useSyncStatus() {
  return useSyncExternalStore(sync.subscribe, sync.getStatus);
}

/** Every folder I can reach (mine and shared with me), as I see them. */
export function useMyFolders(): ViewFolder[] | undefined {
  return useLiveQuery(() => {
    const id = currentUser();
    return id ? loadViewFolders(db, id) : [];
  }, []);
}

export function useFolderMembers(folderId: string | null | undefined): FolderMember[] | undefined {
  return useLiveQuery(() => (folderId ? db.folder_members.where('folder_id').equals(folderId).toArray() : []), [folderId]);
}

/** True while any text field has focus (the nav arrow hides then). */
export function useTypingFocus() {
  const [typing, setTyping] = useState(false);
  useEffect(() => {
    const check = () => {
      const el = document.activeElement as HTMLElement | null;
      setTyping(!!el && (el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'color'].includes((el as HTMLInputElement).type)) || el.isContentEditable));
    };
    const later = () => setTimeout(check, 0);
    document.addEventListener('focusin', check);
    document.addEventListener('focusout', later);
    return () => {
      document.removeEventListener('focusin', check);
      document.removeEventListener('focusout', later);
    };
  }, []);
  return typing;
}

/**
 * Hold gesture: fires after HOLD_MS without moving. Returns props to spread
 * on the element. Nothing changes while the finger is down (so nothing looks
 * like it's opening before it does); when the hold fires the menu simply opens.
 * A normal tap still calls onTap.
 */
/** How long a press must last to open a hold menu. */
export const HOLD_MS = 300;


/**
 * After a hold opens a menu, the finger is still down. Letting go would count as
 * a tap on whatever is now under it (the dimmed background, or a menu button),
 * closing the menu or choosing something. Swallow that one release.
 */
let swallowArmed = 0;
let swallowClicksUntil = 0;
/** While a finger that opened a menu is still down, nothing on the page can be selected. */
let holdingTimer: ReturnType<typeof setTimeout> | null = null;
function setHolding(on: boolean) {
  if (typeof document === 'undefined') return;
  if (holdingTimer) clearTimeout(holdingTimer);
  holdingTimer = null;
  if (on) document.documentElement.dataset.holding = '';
  else
    holdingTimer = setTimeout(() => {
      delete document.documentElement.dataset.holding;
      window.getSelection()?.removeAllRanges();
    }, 600);
  window.getSelection()?.removeAllRanges();
}
export function armReleaseGuard() {
  swallowArmed = Date.now();
  setHolding(true);
}
if (typeof document !== 'undefined') {
  const onUp = () => {
    if (swallowArmed && Date.now() - swallowArmed < 10000) {
      swallowClicksUntil = Date.now() + 700;
      setHolding(false);
    }
    swallowArmed = 0;
  };
  // a phone's own long-press (text selection, link preview) is blocked while holding
  document.addEventListener('selectstart', (e) => {
    if (swallowArmed) e.preventDefault();
  }, true);
  document.addEventListener('contextmenu', (e) => {
    if (swallowArmed) e.preventDefault();
  }, true);
  document.addEventListener('pointerup', onUp, true);
  document.addEventListener('pointercancel', onUp, true);
  document.addEventListener('touchend', onUp, true);
  const eat = (e: Event) => {
    if (swallowArmed || Date.now() < swallowClicksUntil) {
      e.preventDefault();
      e.stopPropagation();
      if (e.type === 'click') swallowClicksUntil = 0;
    }
  };
  document.addEventListener('click', eat, true);
  document.addEventListener('mousedown', eat, true);
  document.addEventListener('mouseup', eat, true);
}

export function useHold(onHold: () => void, onTap?: () => void, opts: { mouseHold?: boolean } = {}) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const held = useRef(false);
  const firedAt = useRef(0);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const fire = () => {
    held.current = true;
    firedAt.current = Date.now();
    navigator.vibrate?.(12);
    onHold();
  };
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    // with a mouse, right-click opens the menu; click and hold is for dragging things into order
    if (e.pointerType === 'mouse' && opts.mouseHold !== true) {
      held.current = false;
      return;
    }
    held.current = false;
    start.current = { x: e.clientX, y: e.clientY };
    if (timer.current) clearTimeout(timer.current);
    // nothing changes on screen while holding; it pops only once the menu really opens
    timer.current = setTimeout(() => {
      timer.current = null;
      armReleaseGuard();
      fire();
    }, HOLD_MS);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (timer.current && start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 10) clear();
  };
  const onPointerUp = () => {
    if (timer.current) clear();
  };
  const onClick = (e: React.MouseEvent) => {
    if (held.current) {
      e.preventDefault();
      e.stopPropagation();
      held.current = false;
      return;
    }
    onTap?.();
  };
  const onContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    // a touch hold that just opened the menu also sends contextmenu; any other right-click opens it
    if (Date.now() - firedAt.current > 800) {
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
      fire();
    }
  };
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);
  return {
    onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp, onPointerLeave: onPointerUp, onClick, onContextMenu,
    'data-hold': '',
  };
}

/** Latest activity per note in a folder (newest bubble, or creation). */
export function useNoteActivity(folderId: string): Map<string, string> | undefined {
  return useLiveQuery(async () => {
    const notes = await db.notes.where('folder_id').equals(folderId).toArray();
    const versions = await db.note_versions.where('note_id').anyOf(notes.map((n) => n.id)).toArray();
    const entries = await db.entries.where('version_id').anyOf(versions.map((v) => v.id)).toArray();
    const noteOf = new Map(versions.map((v) => [v.id, v.note_id]));
    const out = new Map<string, string>();
    for (const n of notes) out.set(n.id, n.updated_at > n.created_at ? n.updated_at : n.created_at);
    for (const e of entries) {
      const id = noteOf.get(e.version_id)!;
      const at = e.edited_at && e.edited_at > e.created_at ? e.edited_at : e.created_at;
      if (at > (out.get(id) ?? '')) out.set(id, at);
    }
    return out;
  }, [folderId]);
}

export interface FolderActivity {
  at: string;
  preview: string;
}

/** Latest activity and a preview line per folder (includes sub-folders for sorting). */
export function useFolderActivity(): Map<string, FolderActivity> | undefined {
  return useLiveQuery(async () => {
    const id = currentUser();
    if (!id) return new Map();
    // the newest bubbles are enough to rank folders; reading every bubble made the
    // Folders tab slow and redrew it on every change
    const [folders, notes, versions, entries] = await Promise.all([
      loadViewFolders(db, id),
      db.notes.toArray(),
      db.note_versions.toArray(),
      db.entries.orderBy('created_at').reverse().limit(1500).toArray(),
    ]);
    const noteOfVersion = new Map(versions.map((v) => [v.id, v.note_id]));
    const noteById = new Map(notes.map((n) => [n.id, n]));
    const out = new Map<string, FolderActivity>();
    const bump = (fid: string, at: string, preview: string) => {
      const cur = out.get(fid);
      if (!cur || at > cur.at) out.set(fid, { at, preview });
    };
    for (const f of folders) bump(f.id, f.created_at, '');
    for (const n of notes) if (!n.is_central) bump(n.folder_id, n.created_at, n.title ?? '');
    for (const e of entries) {
      const n = noteById.get(noteOfVersion.get(e.version_id) ?? '');
      if (!n) continue;
      const text = n.locked ? '🔒 Locked' : e.type === 'checklist' ? `☑ ${e.body}` : e.body.replace(/\s+/g, ' ');
      bump(n.folder_id, e.created_at, n.is_central ? text : `${n.title}: ${text}`);
    }
    // roll activity up to parents for sorting (keep their own preview)
    const parent = new Map(folders.map((f) => [f.id, f.parent_folder_id]));
    for (const f of folders) {
      const mine = out.get(f.id);
      if (!mine) continue;
      let p = parent.get(f.id);
      for (let i = 0; p && i < 64; i++) {
        const cur = out.get(p);
        if (cur && mine.at > cur.at) out.set(p, { at: mine.at, preview: cur.preview || `${f.name} updated` });
        p = parent.get(p);
      }
    }
    return out;
  }, []);
}

// Making a date formatter is slow (it dominated redraws of long chats), so make each once.
const FMT = {
  time: new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' }),
  weekday: new Intl.DateTimeFormat(undefined, { weekday: 'short' }),
  day: new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }),
  dayYear: new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' }),
};
const labelCache = new Map<string, string>();
let labelDay = '';

export function timeLabel(iso: string) {
  const now = new Date();
  const today = now.toDateString();
  if (today !== labelDay) {
    labelCache.clear();
    labelDay = today;
  }
  const hit = labelCache.get(iso);
  if (hit) return hit;
  const d = new Date(iso);
  let out: string;
  if (d.toDateString() === today) out = FMT.time.format(d);
  else if ((now.getTime() - d.getTime()) / 86400000 < 6) out = FMT.weekday.format(d);
  else out = (d.getFullYear() === now.getFullYear() ? FMT.day : FMT.dayYear).format(d);
  if (labelCache.size > 5000) labelCache.clear();
  labelCache.set(iso, out);
  return out;
}
