// Click and hold with a mouse, then drag, to put things in your own order (a computer;
// phones hold for the menu instead). Items in a group carry data-reorder="<group>:<id>".
import { useEffect, useRef, useState } from 'react';

/**
 * The picked-up copy that follows the pointer, like a sticky note being dragged: a
 * clone of the item drawn on <body>, while the item itself shows as a dashed gap.
 */
export function makeGhost(el: HTMLElement, x: number, y: number) {
  const r = el.getBoundingClientRect();
  const ox = x - r.left;
  const oy = y - r.top;
  const wrap = document.createElement('div');
  wrap.className = 'drag-float';
  wrap.style.width = `${r.width}px`;
  wrap.style.height = `${r.height}px`;
  const copy = el.cloneNode(true) as HTMLElement;
  copy.classList.remove('lifted', 'drag-gap');
  copy.removeAttribute('data-reorder');
  copy.removeAttribute('data-pin');
  wrap.appendChild(copy);
  document.body.appendChild(wrap);
  const move = (nx: number, ny: number) => {
    wrap.style.transform = `translate(${nx - ox}px, ${ny - oy}px)`;
  };
  move(x, y);
  return { move, remove: () => wrap.remove() };
}

/** Sorts by a saved order; items without a saved place keep their default order, after the rest. */
export function withOrder<T>(items: T[], idOf: (t: T) => string, order: string[] | undefined): T[] {
  if (!order?.length) return items;
  const rank = new Map(order.map((id, i) => [id, i]));
  return [...items].sort((a, b) => (rank.get(idOf(a)) ?? Infinity) - (rank.get(idOf(b)) ?? Infinity));
}

export function useMouseReorder<T>(group: string, items: T[], idOf: (t: T) => string, onDrop: (ids: string[]) => void) {
  const [drag, setDrag] = useState<{ id: string; order: string[] } | null>(null);
  const pending = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> } | null>(null);
  const ghost = useRef<ReturnType<typeof makeGhost> | null>(null);
  const dropped = useRef(0);
  const latest = useRef({ items, idOf, onDrop });
  latest.current = { items, idOf, onDrop };

  useEffect(() => {
    const move = (e: PointerEvent) => {
      const p = pending.current;
      if (p && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 6) {
        clearTimeout(p.timer);
        pending.current = null;
      }
      ghost.current?.move(e.clientX, e.clientY);
      setDrag((d) => {
        if (!d) return d;
        const under = document
          .elementsFromPoint(e.clientX, e.clientY)
          .map((el) => (el as HTMLElement).closest?.('[data-reorder]') as HTMLElement | null)
          .find((el) => el && el.dataset.reorder!.startsWith(`${group}:`) && el.dataset.reorder !== `${group}:${d.id}`);
        if (!under) return d;
        const target = d.order.indexOf(under.dataset.reorder!.slice(group.length + 1));
        if (target < 0) return d;
        const order = d.order.filter((x) => x !== d.id);
        order.splice(target, 0, d.id);
        return { ...d, order };
      });
    };
    const up = () => {
      if (pending.current) {
        clearTimeout(pending.current.timer);
        pending.current = null;
      }
      ghost.current?.remove();
      ghost.current = null;
      setDrag((d) => {
        if (d) {
          dropped.current = Date.now();
          latest.current.onDrop(d.order);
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
      ghost.current?.remove();
    };
  }, [group]);

  const byId = new Map(items.map((t) => [idOf(t), t]));
  const shown = drag ? (drag.order.map((id) => byId.get(id)).filter(Boolean) as T[]) : items;
  return {
    shown,
    dragId: drag?.id ?? null,
    /** A click right after a drop isn't an "open". */
    justDropped: () => Date.now() - dropped.current < 300,
    props: (id: string) => ({
      'data-reorder': `${group}:${id}`,
      onPointerDownCapture: (e: React.PointerEvent) => {
        if (e.pointerType !== 'mouse' || e.button !== 0) return;
        const el = e.currentTarget as HTMLElement;
        const x = e.clientX;
        const y = e.clientY;
        pending.current = {
          x, y,
          timer: setTimeout(() => {
            pending.current = null;
            ghost.current = makeGhost(el, x, y);
            setDrag({ id, order: latest.current.items.map(latest.current.idOf) });
          }, 220),
        };
      },
    }),
  };
}
