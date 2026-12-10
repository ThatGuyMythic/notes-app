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

/** Grabs a frame from a video for its poster, plus its size and length. */
export async function videoFrame(blob: Blob): Promise<{ bitmap: ImageBitmap; width: number; height: number; durationMs: number }> {
  const url = URL.createObjectURL(blob);
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.src = url;
  try {
    await new Promise<void>((res, rej) => {
      v.onloadeddata = () => res();
      v.onerror = () => rej(new Error("This video can't be read on this device"));
      setTimeout(() => rej(new Error('Timed out reading the video')), 20000);
    });
    const at = Math.min(1, (v.duration || 0) * 0.1);
    if (at > 0) {
      await new Promise<void>((res) => {
        v.onseeked = () => res();
        v.currentTime = at;
        setTimeout(res, 3000);
      });
    }
    const bitmap = await createImageBitmap(v);
    return { bitmap, width: v.videoWidth, height: v.videoHeight, durationMs: Math.round((v.duration || 0) * 1000) };
  } finally {
    URL.revokeObjectURL(url);
    v.removeAttribute('src');
    v.load();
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
    source = f.bitmap;
    durationMs = f.durationMs;
    size = { width: f.width, height: f.height };
  }
  const r = await runWorker({ source, mime: info.mime, sizes: null, isVideo, lossless, quality: QUALITY[quality] });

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
