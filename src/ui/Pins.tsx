// Chips on the home screen: pinned searches and pinned folders, each with a
// live count. Tap a search chip to run it, tap a folder chip to open it.
// Hold a chip for its menu; hold and drag to move it.
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef, useState } from 'react';
import { reorderPins, toast, unpin } from '../lib/app';
import { db } from '../lib/db';
import { search } from '../lib/search';
import type { Folder, Pin } from '../shared/types';
import { armReleaseGuard, HOLD_MS, usePrefs } from './hooks';
import { makeGhost } from './reorder';
import { useUi } from './ui';

const keyOf = (p: Pin) => (p.kind === 'search' ? `s:${p.term.toLowerCase()}` : `f:${p.id}`);

function usePinCounts(pins: Pin[]) {
  const sig = pins.map(keyOf).join('|');
  return useLiveQuery(async () => {
    const out = new Map<string, number>();
    const folders = await db.folders.toArray();
    const notes = (await db.notes.toArray()).filter((n) => !n.is_central);
    for (const p of pins) {
      if (p.kind === 'search') {
        const groups = await search(db, p.term);
        out.set(keyOf(p), groups.reduce((n, g) => n + g.hits.length, 0));
      } else {
        const tree = new Set([p.id]);
        let grew = true;
        while (grew) {
          grew = false;
          for (const f of folders) if (f.parent_folder_id && tree.has(f.parent_folder_id) && !tree.has(f.id)) {
            tree.add(f.id);
            grew = true;
          }
        }
        out.set(keyOf(p), notes.filter((n) => tree.has(n.folder_id)).length);
      }
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);
}

export function PinChips({ folders, onSearch }: { folders: Folder[]; onSearch(term: string): void }) {
  const ui = useUi();
  const prefs = usePrefs();
  // folder pins whose folder is gone are dropped from view
  const pins = (prefs.pins ?? []).filter((p) => p.kind === 'search' || folders.some((f) => f.id === p.id));
  const counts = usePinCounts(pins);
  const [order, setOrder] = useState<string[] | null>(null); // while dragging
  const press = useRef<{ key: string; x: number; y: number; timer: ReturnType<typeof setTimeout>; held: boolean; moved: boolean } | null>(null);
  const ghost = useRef<ReturnType<typeof makeGhost> | null>(null);
  const row = useRef<HTMLDivElement>(null);

  // once a chip is held, stop the row from scrolling so the finger can drag it
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const stop = (e: TouchEvent) => {
      if (press.current?.held) e.preventDefault();
    };
    el.addEventListener('touchmove', stop, { passive: false });
    return () => el.removeEventListener('touchmove', stop);
  }, [pins.length > 0]);

  if (pins.length === 0) return null;
  const byKey = new Map(pins.map((p) => [keyOf(p), p]));
  const shown = order ? (order.map((k) => byKey.get(k)).filter(Boolean) as Pin[]) : pins;

  function menu(p: Pin) {
    const label = p.kind === 'search' ? `Search “${p.term}”` : folders.find((f) => f.id === p.id)?.name ?? 'Folder';
    ui.actions(label, [
      ...(p.kind === 'search' ? [{ label: 'Run this search', run: () => onSearch(p.term) }] : [{ label: 'Open folder', run: () => ui.push({ name: 'folder', id: p.id }) }]),
      {
        label: 'Unpin',
        danger: true,
        run: async () => {
          if (await ui.confirm(`Remove “${label}” from your pinned chips? ${p.kind === 'search' ? 'Nothing is deleted.' : 'The folder itself stays.'}`, 'Unpin')) {
            const err = await unpin(p);
            if (err) toast(err);
          }
        },
      },
    ]);
  }

  function down(e: React.PointerEvent, p: Pin) {
    if (e.button !== 0) return;
    const mouse = e.pointerType === 'mouse';
    const chip = e.currentTarget as HTMLElement;
    const key = keyOf(p);
    const st = {
      key, x: e.clientX, y: e.clientY, held: false, moved: false,
      timer: setTimeout(() => {
        st.held = true;
        armReleaseGuard();
        if (mouse) {
          // a computer: click and hold picks the chip up to move it (right-click is the menu)
          st.moved = true;
          ghost.current = makeGhost(chip, st.x, st.y);
          setOrder(pins.map(keyOf));
          return;
        }
        // the menu opens now; sliding the finger afterwards picks the chip up instead
        navigator.vibrate?.(12);
        menu(p);
      }, mouse ? 220 : HOLD_MS),
    };
    press.current = st;
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  }
  function move(e: React.PointerEvent) {
    const st = press.current;
    if (!st) return;
    const far = Math.hypot(e.clientX - st.x, e.clientY - st.y) > 8;
    if (!st.held) {
      if (far) {
        clearTimeout(st.timer);
        press.current = null; // a scroll, not a press
      }
      return;
    }
    if (!far && !st.moved) return;
    if (!st.moved) {
      st.moved = true;
      ui.close();
      const chip = document.querySelector<HTMLElement>(`[data-pin="${CSS.escape(st.key)}"]`);
      if (chip) ghost.current = makeGhost(chip, e.clientX, e.clientY);
      setOrder(pins.map(keyOf));
    }
    ghost.current?.move(e.clientX, e.clientY);
    const under = document
      .elementsFromPoint(e.clientX, e.clientY)
      .find((el) => (el as HTMLElement).dataset?.pin && (el as HTMLElement).dataset.pin !== st.key) as HTMLElement | undefined;
    if (under) {
      setOrder((o) => {
        if (!o) return o;
        const target = o.indexOf(under.dataset.pin!);
        const next = o.filter((k) => k !== st.key);
        next.splice(target, 0, st.key);
        return next;
      });
    }
  }
  function up(p: Pin) {
    const st = press.current;
    press.current = null;
    if (!st) return;
    clearTimeout(st.timer);
    if (!st.held) {
      // a tap
      if (p.kind === 'search') onSearch(p.term);
      else ui.push({ name: 'folder', id: p.id });
      return;
    }
    finishDrag(st);
  }
  function finishDrag(st: { moved: boolean }) {
    ghost.current?.remove();
    ghost.current = null;
    if (st.moved) {
      setOrder((o) => {
        if (o) void reorderPins(o.map((k) => byKey.get(k)!).filter(Boolean));
        return null;
      });
    } else setOrder(null);
  }

  return (
    <div className="pin-row" ref={row}>
      {shown.map((p) => {
        const key = keyOf(p);
        const f = p.kind === 'folder' ? folders.find((x) => x.id === p.id) : null;
        const n = counts?.get(key);
        return (
          <button
            key={key}
            data-pin={key}
            className={`pin-chip ${p.kind}${press.current?.key === key && order ? ' lifted' : ''}`}
            onPointerDown={(e) => down(e, p)}
            onPointerMove={move}
            onPointerUp={() => up(p)}
            onPointerCancel={() => {
              const st = press.current;
              press.current = null;
              if (!st) return;
              clearTimeout(st.timer);
              // an open menu stays open; a chip being moved is dropped where it is
              if (st.held) finishDrag(st);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              if (press.current) clearTimeout(press.current.timer);
              press.current = null;
              setOrder(null);
              menu(p);
            }}
          >
            {f ? <span className="pin-dot" style={{ background: f.color }} /> : <span className="pin-search">⌕</span>}
            <span className="pin-label">{p.kind === 'search' ? p.term : f?.name}</span>
            {n !== undefined && <span className="pin-count">{n}</span>}
          </button>
        );
      })}
    </div>
  );
}
