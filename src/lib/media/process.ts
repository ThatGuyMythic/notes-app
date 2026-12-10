// Turns an original photo/video into display copies using the worker.
import type { DisplayCopy, DisplaySize, ImageFormat, Media } from '../../shared/types';
import { looksLikeScreenshot, QUALITY } from './plan';
import type { WorkRequest, WorkResult } from './worker';

export interface ProcessedFile {
  name: string;
  blob: Blob;
}

export interface Processed {
  patch: Pick<Media, 'display' | 'width' | 'height' | 'duration_ms' | 'placeholder' | 'lossless' | 'display_bytes'>;
  files: ProcessedFile[];
}

let worker: Worker | null = null;
let seq = 0;
const waiting = new Map<number, (r: WorkResult) => void>();

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<WorkResult>) => {
      waiting.get(e.data.id)?.(e.data);
      waiting.delete(e.data.id);
    };
  }
  return worker;
}

function runWorker(req: Omit<WorkRequest, 'id'>): Promise<WorkResult> {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    waiting.set(id, (r) => (r.error ? reject(new Error(r.error)) : resolve(r)));
    const transfer = req.source instanceof ImageBitmap ? [req.source] : [];
    getWorker().postMessage({ ...req, id }, transfer);
  });
}

/** Waits for a promise, or fails after ms. */
function within<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`Timed out ${what}`)), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

/**
 * Grabs a frame from a video for its poster, plus its size and length.
 * Android Chrome only loads videos that are in the page and "playing", so the
 * element is attached off-screen and played muted for a moment.
 */
export async function videoFrame(blob: Blob): Promise<{ bitmap: ImageBitmap | null; width: number; height: number; durationMs: number }> {
  const url = URL.createObjectURL(blob);
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.setAttribute('playsinline', '');
  v.setAttribute('muted', '');
  v.preload = 'auto';
  v.style.cssText = 'position:fixed;left:-10px;top:-10px;width:2px;height:2px;opacity:0;pointer-events:none';
  document.body.appendChild(v);
  v.src = url;
  try {
    await within(
      new Promise<void>((res, rej) => {
        v.onloadedmetadata = () => res();
        v.onerror = () => rej(new Error("UNDECODABLE: this video can't be read on this device"));
      }),
      20000,
      'reading the video',
    );
    const width = v.videoWidth;
    const height = v.videoHeight;
    const durationMs = Number.isFinite(v.duration) ? Math.round(v.duration * 1000) : 0;
    let bitmap: ImageBitmap | null = null;
    try {
      // get a real frame decoded: play briefly, then seek a little way in
      await within(v.play().catch(() => undefined), 4000, 'starting the video');
      v.pause();
      const at = Math.min(1, (v.duration || 0) * 0.1);
      if (at > 0 && Number.isFinite(at)) {
        await within(
          new Promise<void>((res) => {
            v.onseeked = () => res();
            v.currentTime = at;
          }),
          5000,
          'seeking the video',
        );
      }
      if (v.readyState < 2) {
        await within(new Promise<void>((res) => (v.onloadeddata = () => res())), 5000, 'loading a frame');
      }
      bitmap = await within(createImageBitmap(v), 5000, 'capturing a frame');
    } catch {
      bitmap = null; // no poster; the video itself still uploads and plays
    }
    return { bitmap, width, height, durationMs };
  } finally {
    v.pause();
    v.removeAttribute('src');
    v.load();
    v.remove();
    URL.revokeObjectURL(url);
  }
}

export async function processMedia(
  original: Blob,
  info: { type: 'image' | 'video'; mime: string; name: string; rev: number },
  quality: 'standard' | 'high',
): Promise<Processed> {
  const isVideo = info.type === 'video';
  const lossless = !isVideo && looksLikeScreenshot(info.name, info.mime);
  let source: Blob | ImageBitmap = original;
  let durationMs: number | null = null;
  let size: { width: number; height: number } | null = null;
  if (isVideo) {
    const f = await videoFrame(original);
    durationMs = f.durationMs;
    size = { width: f.width, height: f.height };
    if (!f.bitmap) {
      // no frame to show: keep the length and size, skip the poster
      return {
        files: [],
        patch: { display: { rev: info.rev }, width: f.width || null, height: f.height || null, duration_ms: f.durationMs || null, placeholder: null, lossless: false, display_bytes: 0 },
      };
    }
    source = f.bitmap;
  }
  const r = await within(
    runWorker({ source, mime: info.mime, sizes: null, isVideo, lossless, quality: QUALITY[quality] }),
    5 * 60_000,
    'making display copies',
  );

  const files: ProcessedFile[] = [];
  const display: Media['display'] = { rev: info.rev };
  let bytes = 0;
  for (const c of r.copies) {
    const entry: DisplayCopy = { w: c.w, h: c.h, files: {} };
    const add = (fmt: ImageFormat, buf: ArrayBuffer | undefined) => {
      if (!buf) return;
      const name = `${c.size}.${fmt}`;
      files.push({ name, blob: new Blob([buf], { type: `image/${fmt}` }) });
      entry.files[fmt] = { name, bytes: buf.byteLength };
      bytes += buf.byteLength;
    };
    add('avif', c.avif);
    add('webp', c.webp);
    display[c.size as DisplaySize] = entry;
  }
  return {
    files,
    patch: {
      display,
      width: size?.width ?? r.width,
      height: size?.height ?? r.height,
      duration_ms: durationMs,
      placeholder: r.placeholder,
      lossless,
      display_bytes: bytes,
    },
  };
}

let avifOk: Promise<boolean> | null = null;
/** Can this browser show AVIF? (else use WebP) */
export function canShowAvif() {
  if (!avifOk) {
    avifOk = new Promise((resolve) => {
      const img = new Image();
      img.onload = () => resolve(img.width > 0);
      img.onerror = () => resolve(false);
      img.src =
        'data:image/avif;base64,AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADybWV0YQAAAAAAAAAoaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAGxpYmF2aWYAAAAADnBpdG0AAAAAAAEAAAAeaWxvYwAAAABEAAABAAEAAAABAAABGgAAAB0AAAAoaWluZgAAAAAAAQAAABppbmZlAgAAAAABAABhdjAxQ29sb3IAAAAAamlwcnAAAABLaXBjbwAAABRpc3BlAAAAAAAAAAIAAAACAAAAEHBpeGkAAAAAAwgICAAAAAxhdjFDgQ0MAAAAABNjb2xybmNseAACAAIAAYAAAAAXaXBtYQAAAAAAAAABAAEEAQKDBAAAACVtZGF0EgAKCBgANogQEAwgMg8f8D///8WfhwB8+ErK42A=';
    });
  }
  return avifOk;
}
