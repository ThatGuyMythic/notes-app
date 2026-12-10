import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useRef, useState } from 'react';
import { media as engine, toast } from '../lib/app';
import { db } from '../lib/db';
import { formatDuration } from '../lib/media/plan';
import type { DisplaySize, Media } from '../shared/types';
import { Icon } from './Icon';
import { useUi } from './ui';

/** Resolves a display copy (or the local original while processing) to a URL. */
function useMediaSrc(m: Media, size: DisplaySize) {
  const [src, setSrc] = useState<string | null>(null);
  const key = `${m.id}/${size}/${m.status}/${m.display?.rev ?? 0}/${Object.keys(m.display ?? {}).length}`;
  useEffect(() => {
    let live = true;
    engine.displaySrc(m, size).then((u) => live && setSrc(u));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return src;
}

function useJob(mediaId: string) {
  return useLiveQuery(() => db.media_jobs.get(mediaId), [mediaId]);
}

function Tile({ m, size, onOpen, more }: { m: Media; size: DisplaySize; onOpen(): void; more?: number }) {
  const src = useMediaSrc(m, size);
  const job = useJob(m.id);
  const [loaded, setLoaded] = useState(false);
  const pending = m.status !== 'ready';
  const label = job
    ? job.attempts > 0
      ? 'Will retry…'
      : job.stage === 'upload'
        ? 'Uploading…'
        : job.stage === 'copy'
          ? 'Copying…'
          : 'Preparing…'
    : pending
      ? 'Uploading on another device…'
      : null;
  return (
    <button
      className="media-tile"
      onClick={(e) => {
        e.stopPropagation();
        onOpen();
      }}
      aria-label={m.type === 'video' ? 'Play video' : 'Open photo'}
      style={m.placeholder ? { backgroundImage: `url(${m.placeholder})` } : undefined}
    >
      {src && <img src={src} alt="" draggable={false} className={loaded ? 'in' : ''} onLoad={() => setLoaded(true)} />}
      {!src && m.status === 'ready' && !m.display?.thumb && (
        <span className="no-preview">
          <Icon name={m.type === 'video' ? 'play' : 'note'} />
          No preview · tap to download
        </span>
      )}
      {m.type === 'video' && (
        <span className="video-badge">
          <Icon name="play" size={14} />
          {m.duration_ms ? formatDuration(m.duration_ms) : ''}
        </span>
      )}
      {label && <span className="media-status">{label}</span>}
      {more ? <span className="media-more">+{more}</span> : null}
    </button>
  );
}

/** The photos/videos of one bubble, laid out like a messaging app. */
export function MediaGroup({ items, caption }: { items: Media[]; caption?: string }) {
  const ui = useUi();
  const list = [...items].sort((a, b) => a.position - b.position);
  if (list.length === 0) return <div className="media-missing">Photo unavailable</div>;
  const open = (i: number) => ui.show(<Viewer items={list} start={i} caption={caption} onClose={ui.close} />);
  const shown = list.slice(0, 4);
  const extra = list.length - shown.length;
  const one = list.length === 1 ? list[0] : null;
  const ratio = one && one.width && one.height ? Math.max(0.6, Math.min(1.9, one.width / one.height)) : 1;
  return (
    <div className={`media-group n${Math.min(list.length, 4)}`} style={one ? { aspectRatio: String(ratio) } : undefined}>
      {shown.map((m, i) => (
        <Tile
          key={m.id}
          m={m}
          // big tiles get the sharper copy; small grid cells use thumbnails
          size={list.length <= 2 || (list.length === 3 && i === 0) ? 'medium' : 'thumb'}
          onOpen={() => open(i)}
          more={i === 3 && extra > 0 ? extra : undefined}
        />
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Full-screen viewer: pinch to zoom, drag to pan, double-tap, swipe between items

function Viewer({ items, start, caption, onClose }: { items: Media[]; start: number; caption?: string; onClose(): void }) {
  const [index, setIndex] = useState(start);
  const m = items[index];
  const go = (d: number) => setIndex((i) => Math.min(items.length - 1, Math.max(0, i + d)));
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') go(1);
      if (e.key === 'ArrowLeft') go(-1);
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function download() {
    const url = await engine.originalSrc(m);
    if (!url) return toast('The original is not available yet (still uploading, or you are offline).');
    try {
      const blob = await (await fetch(url)).blob();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `${m.type === 'video' ? 'video' : 'photo'}-${m.created_at.slice(0, 10)}.${m.original_name.split('.').pop()}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    } catch {
      toast('Download failed. Try again when you are online.');
    }
  }

  return (
    <div className="viewer" role="dialog" aria-label="Media viewer">
      <div className="viewer-top">
        <button className="icon-btn" aria-label="Close" onClick={onClose}><Icon name="close" /></button>
        <span className="viewer-count">{items.length > 1 ? `${index + 1} of ${items.length}` : ''}</span>
        <button className="icon-btn" aria-label="Download original" onClick={download}><Icon name="download" /></button>
      </div>
      {m.type === 'video' ? (
        <VideoView key={m.id} m={m} onSwipe={go} />
      ) : (
        <ZoomImage key={m.id} m={m} onSwipe={go} />
      )}
      {items.length > 1 && (
        <>
          <button className="viewer-nav prev" aria-label="Previous" disabled={index === 0} onClick={() => go(-1)}><Icon name="back" /></button>
          <button className="viewer-nav next" aria-label="Next" disabled={index === items.length - 1} onClick={() => go(1)}><Icon name="chevron" /></button>
        </>
      )}
      {caption && <div className="viewer-caption">{caption}</div>}
    </div>
  );
}

function VideoView({ m, onSwipe }: { m: Media; onSwipe(d: number): void }) {
  const [src, setSrc] = useState<string | null>(null);
  const poster = useMediaSrc(m, 'medium');
  useEffect(() => {
    engine.originalSrc(m).then(setSrc);
  }, [m]);
  const startX = useRef<number | null>(null);
  return (
    <div
      className="viewer-stage"
      onPointerDown={(e) => (startX.current = e.clientX)}
      onPointerUp={(e) => {
        if (startX.current !== null && Math.abs(e.clientX - startX.current) > 80) onSwipe(e.clientX < startX.current ? 1 : -1);
        startX.current = null;
      }}
    >
      {src ? (
        <video src={src} poster={poster ?? undefined} controls autoPlay playsInline className="viewer-video" />
      ) : (
        <div className="viewer-wait">{m.status === 'ready' ? 'Loading…' : 'This video is still uploading.'}</div>
      )}
    </div>
  );
}

function ZoomImage({ m, onSwipe }: { m: Media; onSwipe(d: number): void }) {
  const large = useMediaSrc(m, 'large');
  const medium = useMediaSrc(m, 'medium');
  const src = large ?? medium;
  const [t, setT] = useState({ s: 1, x: 0, y: 0 });
  const [animate, setAnimate] = useState(false);
  const pts = useRef(new Map<number, { x: number; y: number }>());
  const start = useRef<{ s: number; x: number; y: number; d: number; cx: number; cy: number; px: number; py: number } | null>(null);
  const origin = useRef({ x: 0, y: 0 }); // centre of the stage on screen
  const lastTap = useRef(0);
  const swipeX = useRef(0);

  const dist = () => {
    const [a, b] = [...pts.current.values()];
    return Math.hypot(a.x - b.x, a.y - b.y);
  };
  const center = () => {
    const v = [...pts.current.values()];
    return { x: v.reduce((s, p) => s + p.x, 0) / v.length, y: v.reduce((s, p) => s + p.y, 0) / v.length };
  };
  const begin = () => {
    const c = center();
    start.current = { ...t, d: pts.current.size === 2 ? dist() : 0, cx: c.x - origin.current.x, cy: c.y - origin.current.y, px: c.x, py: c.y };
  };

  return (
    <div
      className="viewer-stage zoom"
      onPointerDown={(e) => {
        (e.target as Element).setPointerCapture?.(e.pointerId);
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        origin.current = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        setAnimate(false);
        swipeX.current = 0;
        begin();
      }}
      onPointerMove={(e) => {
        if (!pts.current.has(e.pointerId) || !start.current) return;
        pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const st = start.current;
        const c = center();
        if (pts.current.size === 2 && st.d > 0) {
          const s = Math.min(6, Math.max(1, (st.s * dist()) / st.d));
          // keep the point between the fingers in place while zooming
          const k = s / st.s;
          const cx = c.x - origin.current.x;
          const cy = c.y - origin.current.y;
          setT({ s, x: cx - (st.cx - st.x) * k, y: cy - (st.cy - st.y) * k });
        } else if (pts.current.size === 1) {
          if (st.s > 1) setT({ s: st.s, x: st.x + (c.x - st.px), y: st.y + (c.y - st.py) });
          else swipeX.current = c.x - st.px;
        }
      }}
      onPointerUp={(e) => {
        pts.current.delete(e.pointerId);
        if (pts.current.size > 0) {
          begin();
          return;
        }
        const now = Date.now();
        const moved = Math.abs(swipeX.current);
        if (t.s <= 1.02) {
          if (moved > 70) onSwipe(swipeX.current < 0 ? 1 : -1);
          setAnimate(true);
          setT({ s: 1, x: 0, y: 0 });
        }
        if (moved < 8 && now - lastTap.current < 300) {
          // double tap: zoom in on that spot, or back out
          setAnimate(true);
          if (t.s > 1.02) setT({ s: 1, x: 0, y: 0 });
          else {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            const px = e.clientX - r.left - r.width / 2;
            const py = e.clientY - r.top - r.height / 2;
            setT({ s: 2.5, x: -px * 1.5, y: -py * 1.5 });
          }
          lastTap.current = 0;
        } else if (moved < 8) lastTap.current = now;
        start.current = null;
      }}
      onPointerCancel={(e) => pts.current.delete(e.pointerId)}
      onWheel={(e) => {
        // desktop: scroll to zoom toward the cursor
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const cx = e.clientX - r.left - r.width / 2;
        const cy = e.clientY - r.top - r.height / 2;
        setAnimate(false);
        setT((p) => {
          const s = Math.min(6, Math.max(1, p.s * Math.exp(-e.deltaY * 0.0015)));
          if (s === 1) return { s: 1, x: 0, y: 0 };
          const k = s / p.s;
          return { s, x: cx - (cx - p.x) * k, y: cy - (cy - p.y) * k };
        });
      }}
    >
      {m.placeholder && <img className="viewer-ph" src={m.placeholder} alt="" />}
      {src ? (
        <img
          src={src}
          alt=""
          draggable={false}
          className={`viewer-img${animate ? ' animate' : ''}`}
          style={{ transform: `translate(${t.x}px, ${t.y}px) scale(${t.s})` }}
        />
      ) : (
        <div className="viewer-wait">
          {m.status !== 'ready' ? 'This photo is still uploading.' : m.display?.thumb ? 'Loading…' : "This file can't be previewed here. Use ⬇ to download the original."}
        </div>
      )}
    </div>
  );
}
