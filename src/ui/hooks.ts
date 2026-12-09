import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { currentUser, sync } from '../lib/app';
import { db } from '../lib/db';
import type { Folder, Prefs } from '../shared/types';

export const DEFAULT_PREFS: Required<Prefs> = { theme: 'system', accent: '#5aa9e6', base: 'gray', autoOpenFolderId: null };

export function usePrefs(): Required<Prefs> {
  const s = useLiveQuery(() => {
    const id = currentUser();
    return id ? db.settings.get(id) : undefined;
  }, []);
  return { ...DEFAULT_PREFS, ...(s?.prefs ?? {}) } as Required<Prefs>;
}

export function useSyncStatus() {
  return useSyncExternalStore(sync.subscribe, sync.getStatus);
}

export function useMyFolders(): Folder[] | undefined {
  return useLiveQuery(() => {
    const id = currentUser();
    return id ? db.folders.where('owner_id').equals(id).toArray() : [];
  }, []);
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
 * Hold gesture: fires after ~450 ms without moving. Returns props to spread
 * on the element. A normal tap still calls onTap.
 */
export function useHold(onHold: () => void, onTap?: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);
  const held = useRef(false);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  const onPointerDown = useCallback(
    (e: React.PointerEvent) => {
      if (e.button !== 0) return;
      held.current = false;
      start.current = { x: e.clientX, y: e.clientY };
      clear();
      timer.current = setTimeout(() => {
        held.current = true;
        navigator.vibrate?.(15);
        onHold();
      }, 450);
    },
    [onHold],
  );
  const onPointerMove = (e: React.PointerEvent) => {
    if (start.current && Math.hypot(e.clientX - start.current.x, e.clientY - start.current.y) > 10) clear();
  };
  const onPointerUp = () => clear();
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
    if (!held.current) {
      clear();
      held.current = true;
      onHold();
    }
  };
  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp, onPointerLeave: onPointerUp, onClick, onContextMenu };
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
    const [folders, notes, versions, entries] = await Promise.all([
      db.folders.where('owner_id').equals(id).toArray(),
      db.notes.toArray(),
      db.note_versions.toArray(),
      db.entries.toArray(),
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
      const text = e.type === 'checklist' ? `☑ ${e.body}` : e.body.replace(/\s+/g, ' ');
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

export function timeLabel(iso: string) {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const days = (now.getTime() - d.getTime()) / 86400000;
  if (days < 6) return d.toLocaleDateString([], { weekday: 'short' });
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}
