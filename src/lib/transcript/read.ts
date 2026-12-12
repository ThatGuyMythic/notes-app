// Reads the text in a photo or a screen recording, on this device. The text reader
// (Tesseract) and its English data are served from Kitt itself (/ocr/, about 7 MB, fetched
// the first time and then kept), so nothing in the picture is sent anywhere.
import type { ReadLine, Transcript, TranscriptMsg } from './layout';
import { classify, layoutLines, mergeFrame } from './layout';

type TWorker = {
  recognize(image: HTMLCanvasElement, options?: object, output?: object): Promise<{ data: { blocks: TBlock[] | null } }>;
  setParameters(p: Record<string, string>): Promise<unknown>;
  terminate(): Promise<unknown>;
};
type TBlock = { paragraphs: { lines: { text: string; confidence: number; bbox: { x0: number; y0: number; x1: number; y1: number }; rowAttributes?: { rowHeight: number } }[] }[] };

// ---- the readers ---------------------------------------------------------------

/** How many readers to run side by side: more on computers and big phones, one on small ones. */
function poolSize() {
  const cores = navigator.hardwareConcurrency || 2;
  const mem = (navigator as Navigator & { deviceMemory?: number }).deviceMemory ?? 4;
  if (mem < 3 || cores < 4) return 1;
  return Math.min(3, cores - 2, Math.floor(mem / 2));
}

async function makeWorker(onLoading?: (p: number) => void): Promise<TWorker> {
  const { createWorker } = await import('tesseract.js');
  const w = (await createWorker('eng', 1, {
    workerPath: '/ocr/worker.min.js',
    // a real worker file (not a copy in memory), so the offline cache can serve it
    workerBlobURL: false,
    corePath: '/ocr/',
    langPath: '/ocr',
    gzip: true,
    logger: (m: { status: string; progress: number }) => {
      if (/loading|initializ/.test(m.status)) onLoading?.(m.progress);
    },
  })) as unknown as TWorker;
  // chat bubbles are scattered around the screen: find text wherever it is
  await w.setParameters({ tessedit_pageseg_mode: '11', preserve_interword_spaces: '1' });
  return w;
}

interface Pool {
  all: TWorker[];
  idle: TWorker[];
  waiting: ((w: TWorker) => void)[];
}
let poolP: Promise<Pool> | null = null;

function getPool(onLoading?: (p: number) => void): Promise<Pool> {
  if (!poolP) {
    poolP = (async () => {
      const first = await makeWorker(onLoading); // the first one also fetches the data
      const rest = await Promise.all(Array.from({ length: poolSize() - 1 }, () => makeWorker().catch(() => null)));
      const all = [first, ...(rest.filter(Boolean) as TWorker[])];
      return { all, idle: [...all], waiting: [] } as Pool;
    })().catch((e) => {
      poolP = null;
      throw e;
    });
  }
  return poolP;
}

async function withWorker<T>(fn: (w: TWorker) => Promise<T>, onLoading?: (p: number) => void): Promise<T> {
  const p = await getPool(onLoading);
  const w = p.idle.pop() ?? (await new Promise<TWorker>((res) => p.waiting.push(res)));
  try {
    return await fn(w);
  } finally {
    const next = p.waiting.shift();
    if (next) next(w);
    else p.idle.push(w);
  }
}

/**
 * Reads one prepared picture (dark text on white) as a block of text (psm 6) or one line (7).
 * Gives the lines with how sure the reader was of each.
 */
export async function readBlock(c: HTMLCanvasElement, psm: '6' | '7' | '11' = '6', onLoading?: (p: number) => void) {
  return withWorker(async (w) => {
    await w.setParameters({ tessedit_pageseg_mode: psm });
    try {
      const r = await w.recognize(c, {}, { blocks: true });
      const lines = (r.data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines));
      return lines.map((l) => ({ text: l.text.trim(), confidence: l.confidence, ...l.bbox }));
    } finally {
      await w.setParameters({ tessedit_pageseg_mode: '11' });
    }
  }, onLoading);
}

/** Readers ready (and how many). */
export async function readersReady(onLoading?: (p: number) => void) {
  return (await getPool(onLoading)).all.length;
}

/** Frees the readers' memory (they're big) when no transcript is being made. */
export async function releaseReader() {
  const p = await poolP?.catch(() => null);
  poolP = null;
  await Promise.all((p?.all ?? []).map((w) => w.terminate()));
}

// ---- getting a picture ready -----------------------------------------------------

interface Prepared {
  canvas: HTMLCanvasElement;
  /** the grey picture before any turning around (to check what's behind each line) */
  lum: Uint8ClampedArray;
  /** where this crop sits in the full picture's height (0–1) */
  top: number;
  bottom: number;
}

/**
 * Draws a picture for reading: a size where phone text is comfortably readable (smaller is
 * much faster), in grey, and with light-on-dark text (white words in a coloured or dark
 * bubble) turned dark-on-light, which the reader handles far better.
 * `crop` leaves out the top and bottom of a screen recording (status bar, typing box).
 */
function prepare(src: CanvasImageSource, w: number, h: number, crop: [number, number] = [0, 0]): Prepared {
  const sy = Math.round(h * crop[0]);
  const sh = Math.round(h * (1 - crop[0] - crop[1]));
  // phone screenshots (about 1080 wide) read just as well at ~820 wide; small pictures are enlarged
  const scale = Math.min(w >= 900 ? 820 / w : Math.min(2, 1000 / w), 4000 / sh);
  const cw = Math.round(w * scale);
  const ch = Math.round(sh * scale);
  const c = document.createElement('canvas');
  c.width = cw;
  c.height = ch;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(src, 0, sy, w, sh, 0, 0, cw, ch);
  const img = g.getImageData(0, 0, cw, ch);
  const d = img.data;
  // grey, plus how colourful each pixel is (bubbles in blue/green carry white text)
  const lum = new Uint8ClampedArray(cw * ch);
  const sat = new Uint8ClampedArray(cw * ch);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const r = d[i], gg = d[i + 1], b = d[i + 2];
    lum[p] = (r * 299 + gg * 587 + b * 114) / 1000;
    sat[p] = Math.max(r, gg, b) - Math.min(r, gg, b);
  }
  // Light text sits on coloured bubbles (blue, green) or on dark backgrounds: turn those areas
  // around so all text is dark on light. A coloured bubble is found as one solid shape (its
  // white letters filled in); a dark background as an area that's mostly dark.
  const W1 = cw + 1;
  const sums = (on: (p: number) => boolean) => {
    const s = new Uint32Array(W1 * (ch + 1));
    for (let y = 0; y < ch; y++) {
      let row = 0;
      for (let x = 0; x < cw; x++) {
        row += on(y * cw + x) ? 1 : 0;
        s[(y + 1) * W1 + x + 1] = s[y * W1 + x + 1] + row;
      }
    }
    return s;
  };
  const box = (s: Uint32Array, x: number, y: number, r: number) => {
    const x0 = Math.max(0, x - r), y0 = Math.max(0, y - r), x1 = Math.min(cw, x + r + 1), y1 = Math.min(ch, y + r + 1);
    return [s[y1 * W1 + x1] - s[y0 * W1 + x1] - s[y1 * W1 + x0] + s[y0 * W1 + x0], (x1 - x0) * (y1 - y0)];
  };
  const k = cw / 1170; // sizes below are for a 1170-wide phone screen
  const r = Math.max(4, Math.round(11 * k));
  // how light a coloured bubble becomes once turned around: stretched to white afterwards,
  // because the reader works best with plain white behind the letters
  const hist = new Uint32Array(256);
  for (let p = 0; p < sat.length; p++) if (sat[p] > 60) hist[255 - lum[p]]++;
  let total = 0;
  for (const n of hist) total += n;
  let bubbleBg = 255;
  if (total > 0) {
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= total / 2) {
        bubbleBg = Math.max(60, v);
        break;
      }
    }
  }
  const colour = sums((p) => sat[p] > 60);
  // grow the coloured shapes over their letters, then shrink back: solid bubbles
  const grown = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) grown[y * cw + x] = box(colour, x, y, r)[0] > 0 ? 1 : 0;
  const grownSum = sums((p) => grown[p] === 1);
  const R = Math.max(10, Math.round(48 * k));
  const dark = sums((p) => lum[p] < 110);
  const shrink = r + Math.max(2, Math.round(4 * k));
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const p = y * cw + x;
      // (shrunk a few pixels more, so the bubble's soft edge isn't kept as a line around the text)
      const [g1, n1] = box(grownSum, x, y, shrink);
      const inBubble = g1 === n1;
      let v = lum[p];
      if (inBubble) v = Math.min(255, ((255 - lum[p]) * 255) / bubbleBg);
      else if (grown[p] || sat[p] > 60) v = 255; // a bubble's coloured rim (blurry in videos): not text
      else {
        const [d2, n2] = box(dark, x, y, R);
        if (d2 > n2 * 0.6) v = 255 - lum[p];
      }
      const o = p * 4;
      d[o] = d[o + 1] = d[o + 2] = v;
    }
  }
  g.putImageData(img, 0, 0);
  return { canvas: c, lum, top: crop[0], bottom: 1 - crop[1] };
}

/**
 * How busy the picture is just around a line (0 = one plain colour). Words in a bubble sit
 * on plain colour; words that are part of a photo, a video or the chat's wallpaper don't.
 */
function busyAround(pr: Prepared, l: { x0: number; y0: number; x1: number; y1: number }) {
  const { lum } = pr;
  const cw = pr.canvas.width;
  const ch = pr.canvas.height;
  const h = Math.max(4, l.y1 - l.y0);
  const pad = Math.round(h * 0.35);
  let n = 0, sum = 0, sq = 0;
  const take = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= cw || y >= ch) return;
    const v = lum[y * cw + x];
    n++;
    sum += v;
    sq += v * v;
  };
  // a thin ring just outside the line's box: above, below, left and right
  for (let x = l.x0 - pad; x <= l.x1 + pad; x += 2) {
    take(x, l.y0 - pad);
    take(x, l.y1 + pad);
  }
  for (let y = l.y0 - pad; y <= l.y1 + pad; y += 2) {
    take(l.x0 - pad, y);
    take(l.x1 + pad, y);
  }
  if (n < 8) return 0;
  const mean = sum / n;
  return Math.sqrt(Math.max(0, sq / n - mean * mean));
}

/**
 * The edges of the bubble a line sits in, found by following the bubble's colour out from
 * the text along a row just above it. Short messages hug their own side even when the text
 * is narrow (or ends in an emoji the reader skips).
 */
function bubbleEdges(pr: Prepared, l: { x0: number; y0: number; x1: number; y1: number }): [number, number] | null {
  const { lum } = pr;
  const cw = pr.canvas.width;
  const ch = pr.canvas.height;
  const h = Math.max(4, l.y1 - l.y0);
  const y = Math.max(0, Math.min(ch - 1, Math.round(l.y0 - h * 0.22)));
  const row = y * cw;
  // the bubble's colour: what's most common just above the text
  const near: number[] = [];
  for (let x = l.x0; x <= l.x1; x += 3) near.push(lum[row + Math.max(0, Math.min(cw - 1, x))]);
  near.sort((a, b) => a - b);
  const bg = near[Math.floor(near.length / 2)] ?? 0;
  const spread = near.filter((v) => Math.abs(v - bg) > 18).length / Math.max(1, near.length);
  if (spread > 0.3) return null; // not a plain bubble here
  const walk = (from: number, dir: number) => {
    let x = from;
    let off = 0;
    while (x > 0 && x < cw - 1) {
      x += dir;
      if (Math.abs(lum[row + x] - bg) > 22) {
        if (++off >= 3) return x - dir * 3;
      } else off = 0;
    }
    return x;
  };
  return [walk(l.x0, -1), walk(l.x1, 1)];
}

async function readPrepared(pr: Prepared, onLoading?: (p: number) => void): Promise<ReadLine[]> {
  const { data } = await withWorker((w) => w.recognize(pr.canvas, {}, { blocks: true, text: false }), onLoading);
  const lines: ReadLine[] = [];
  for (const b of data.blocks ?? []) for (const p of b.paragraphs) for (const l of p.lines) {
    const edges = bubbleEdges(pr, l.bbox);
    lines.push({
      text: l.text, confidence: l.confidence, ...l.bbox, size: l.rowAttributes?.rowHeight, busy: busyAround(pr, l.bbox),
      ...(edges ? { bx0: edges[0], bx1: edges[1] } : {}),
    });
  }
  return lines;
}

export interface Progress {
  stage: 'loading' | 'reading';
  /** 0–1 */
  done: number;
  label: string;
}

/** Reads one photo. */
export async function readImage(blob: Blob, onProgress?: (p: Progress) => void): Promise<Transcript> {
  onProgress?.({ stage: 'loading', done: 0, label: 'Getting the text reader ready…' });
  const bmp = await createImageBitmap(blob);
  const pr = prepare(bmp, bmp.width, bmp.height);
  bmp.close();
  onProgress?.({ stage: 'reading', done: 0.3, label: 'Reading the text…' });
  const lines = await readPrepared(pr, (p) => onProgress?.({ stage: 'loading', done: p * 0.3, label: 'Getting the text reader ready…' }));
  return classify(layoutLines(lines, pr.canvas.width, pr.canvas.height));
}

// ---- screen recordings --------------------------------------------------------

const TW = 24;
const TH = 192;

/** A small grey copy of the frame: enough to tell how far the screen scrolled. */
function thumb(v: HTMLVideoElement, c: HTMLCanvasElement): Uint8ClampedArray {
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(v, 0, 0, TW, TH);
  const d = g.getImageData(0, 0, TW, TH).data;
  const out = new Uint8ClampedArray(TW * TH);
  for (let i = 0; i < out.length; i++) out[i] = (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3;
  return out;
}

/**
 * How far the picture moved up or down between two frames (in thumbnail rows), and how
 * different they still are after lining them up (0–255: a big number means a new screen).
 * Only the middle of the screen is compared: the top and bottom bars don't scroll.
 */
export function shiftBetween(a: Uint8ClampedArray, b: Uint8ClampedArray, w = TW, h = TH, max = 64) {
  const top = Math.round(h * 0.15);
  const bottom = Math.round(h * 0.85);
  let best = 0;
  let bestErr = Infinity;
  for (let s = -max; s <= max; s++) {
    let sum = 0;
    let n = 0;
    for (let y = top; y < bottom; y++) {
      const ya = y + s;
      if (ya < top || ya >= bottom) continue;
      const ra = ya * w;
      const rb = y * w;
      for (let x = 0; x < w; x++) sum += Math.abs(a[ra + x] - b[rb + x]);
      n += w;
    }
    if (n < w * (bottom - top) * 0.4) continue;
    const err = sum / n;
    // prefer no movement when it's a tie (still screens)
    if (err < bestErr - 0.05 || (Math.abs(err - bestErr) <= 0.05 && Math.abs(s) < Math.abs(best))) {
      bestErr = err;
      best = s;
    }
  }
  return { shift: best, err: bestErr };
}

/**
 * Decides, frame by frame, when a frame is worth reading in full: once about half a screen
 * of new text has scrolled in, when the screen settles after moving, or when it changes to
 * something else entirely.
 */
class Watcher {
  private prev: Uint8ClampedArray | null = null;
  private moved = 0;
  private movedSinceRead = false;
  private still = 0;
  private sinceRead = 0;
  needsRead(th: Uint8ClampedArray): boolean {
    this.sinceRead++;
    if (!this.prev) {
      this.prev = th;
      return true;
    }
    const { shift, err } = shiftBetween(this.prev, th);
    this.prev = th;
    // too fast to follow, or a new screen: count it as half a screen of new text
    this.moved += err > 28 ? TH * 0.55 : Math.abs(shift);
    if (shift !== 0 || err > 6) {
      this.movedSinceRead = true;
      this.still = 0;
    } else this.still++;
    return (
      this.moved >= TH * 0.5 ||
      (this.movedSinceRead && this.still >= 4) ||
      (this.movedSinceRead && this.sinceRead >= 60)
    );
  }
  didRead() {
    this.moved = 0;
    this.movedSinceRead = false;
    this.still = 0;
    this.sinceRead = 0;
  }
  get pending() {
    return this.movedSinceRead;
  }
}

/** Where a screen recording's reading got to, so it can carry on after Kitt was closed. */
export interface VideoProgress {
  t: number;
  messages: TranscriptMsg[];
}

const CROP: [number, number] = [0.08, 0.1]; // status bar + chat header; typing box

/**
 * Reads a screen recording. It plays through (quickly) watching every frame to follow the
 * scrolling, and hands frames worth reading to the readers, several at once where the
 * device can. Each message is read several times as it passes; the reading most of them
 * agree on is kept.
 */
export async function readVideo(
  blob: Blob,
  onProgress?: (p: Progress) => void,
  signal?: AbortSignal,
  resume?: VideoProgress,
  onSave?: (p: VideoProgress) => void,
): Promise<Transcript> {
  onProgress?.({ stage: 'loading', done: 0, label: 'Getting the text reader ready…' });
  const p = await getPool((x) => onProgress?.({ stage: 'loading', done: x * 0.05, label: 'Getting the text reader ready…' }));
  const url = URL.createObjectURL(blob);
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.src = url;
  const small = document.createElement('canvas');
  small.width = TW;
  small.height = TH;
  const stats = { frames: 0, reads: 0, ocrMs: 0, workers: p.all.length };
  (globalThis as { __ocrStats?: typeof stats }).__ocrStats = stats; // (for the builder's timing tool)
  try {
    await new Promise<void>((res, rej) => {
      v.onloadeddata = () => res();
      v.onerror = () => rej(new Error('This video can’t be played on this device.'));
    });
    const dur = Number.isFinite(v.duration) ? v.duration : 0;
    (stats as { dur?: number }).dur = dur;
    const pct = (t: number) => Math.round((100 * t) / Math.max(dur, 0.01));
    let all: TranscriptMsg[] = resume?.messages ?? [];
    const watch = new Watcher();
    // frames being read, merged strictly in the order they were taken
    const results = new Map<number, TranscriptMsg[]>();
    let taken = 0;
    let merged = 0;
    const flying = new Set<Promise<void>>();
    let lastT = resume?.t ?? 0;
    const flush = () => {
      while (results.has(merged)) {
        all = mergeFrame(all, results.get(merged)!);
        results.delete(merged);
        merged++;
      }
      onSave?.({ t: lastT, messages: all });
    };
    const take = (t: number) => {
      const id = taken++;
      stats.reads++;
      const pr = prepare(v, v.videoWidth, v.videoHeight, CROP);
      const o0 = performance.now();
      const job: Promise<void> = readPrepared(pr)
        .then((lines) => {
          stats.ocrMs += performance.now() - o0;
          results.set(id, layoutLines(lines, pr.canvas.width, pr.canvas.height, { cutEdges: true }));
          lastT = Math.max(lastT, t);
          flush();
        })
        .finally(() => flying.delete(job));
      flying.add(job);
      return job;
    };
    const pending: Promise<void>[] = [];
    const maxInFlight = p.all.length + 1;
    // wait until a reader is free
    const roomToRead = async () => {
      while (flying.size >= maxInFlight) await Promise.race(flying);
    };
    const report = (t: number) =>
      onProgress?.({ stage: 'reading', done: 0.05 + 0.95 * Math.min(1, t / Math.max(dur, 0.01)), label: `Reading… (${pct(t)}%)` });

    type RVFC = (cb: (now: number, meta: { mediaTime: number }) => void) => number;
    const rvfc = (v as HTMLVideoElement & { requestVideoFrameCallback?: RVFC }).requestVideoFrameCallback?.bind(v);
    if (resume?.t) v.currentTime = resume.t;

    // Playing is much faster than stepping, but browsers pause a video that isn't on screen,
    // so it's played in a tiny corner; if it stalls anyway, stepping takes over from there.
    let stalled = false;
    if (rvfc) {
      v.playbackRate = 2;
      v.style.cssText = 'position:fixed;left:0;bottom:0;width:4px;height:8px;opacity:0.02;pointer-events:none;z-index:-1';
      document.body.appendChild(v);
      await new Promise<void>((res, rej) => {
        let stopped = false;
        let lastFrame = performance.now();
        let holding = false; // paused on purpose (readers busy)
        const dog = setInterval(() => {
          if (stopped || holding || document.visibilityState !== 'visible') {
            lastFrame = performance.now();
            return;
          }
          if (performance.now() - lastFrame > 2500) {
            // no frames for a while: carry on by stepping
            stopped = true;
            stalled = true;
            clearInterval(dog);
            v.pause();
            res();
          }
        }, 500);
        const onFrame = async (_now: number, meta: { mediaTime: number }) => {
          if (stopped) return;
          lastFrame = performance.now();
          if (signal?.aborted) {
            stopped = true;
            clearInterval(dog);
            v.pause();
            return rej(new DOMException('Stopped', 'AbortError'));
          }
          stats.frames++;
          if (watch.needsRead(thumb(v, small))) {
            watch.didRead();
            pending.push(take(meta.mediaTime));
            // the readers are busy: wait for one before going on
            if (flying.size >= maxInFlight) {
              holding = true;
              v.pause();
              await roomToRead();
              holding = false;
              lastFrame = performance.now();
              if (!stopped && !v.ended) void v.play().catch(() => {});
            }
          }
          if (stats.frames % 10 === 0) report(meta.mediaTime);
          if (!v.ended) rvfc(onFrame);
        };
        v.onended = () => {
          stopped = true;
          clearInterval(dog);
          res();
        };
        // paused by the phone (Kitt left the screen): carry on when it's back
        const onVisible = () => {
          if (document.visibilityState === 'visible' && !stopped && v.paused && !v.ended && flying.size < maxInFlight) void v.play().catch(() => {});
        };
        document.addEventListener('visibilitychange', onVisible);
        signal?.addEventListener('abort', () => document.removeEventListener('visibilitychange', onVisible));
        rvfc(onFrame);
        v.play().catch(rej);
      });
      v.remove();
    }
    (stats as { stepped?: boolean }).stepped = !rvfc || stalled;
    if (!rvfc || stalled) {
      // step through the video (older browsers, or playing was stopped by the browser)
      const STEP = 1 / 15;
      const seek = (t: number) =>
        new Promise<void>((res, rej) => {
          v.addEventListener('seeked', () => res(), { once: true });
          v.addEventListener('error', () => rej(new Error('This video can’t be played on this device.')), { once: true });
          v.currentTime = t;
        });
      for (let t = stalled ? v.currentTime : resume?.t ?? 0; t <= dur + 1e-3; t += STEP) {
        if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
        const at = Math.min(t, Math.max(0, dur - 0.02));
        await seek(at);
        stats.frames++;
        if (watch.needsRead(thumb(v, small))) {
          watch.didRead();
          pending.push(take(at));
          await roomToRead();
        }
        if (stats.frames % 15 === 0) report(at);
      }
    }
    // the last screen, if it moved since the last reading
    if (watch.pending || taken === 0) pending.push(take(Math.max(0, dur - 0.02)));
    await Promise.all(pending);
    flush();
    // (a chat's name is only trusted from a still screenshot)
    return { ...classify(all), title: undefined };
  } finally {
    v.pause();
    v.remove();
    URL.revokeObjectURL(url);
    v.removeAttribute('src');
  }
}
