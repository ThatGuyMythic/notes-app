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
type TBlock = { paragraphs: { lines: { text: string; confidence: number; bbox: { x0: number; y0: number; x1: number; y1: number } }[] }[] };

let workerP: Promise<TWorker> | null = null;

function getWorker(onLoading?: (p: number) => void): Promise<TWorker> {
  if (!workerP) {
    workerP = (async () => {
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
    })().catch((e) => {
      workerP = null;
      throw e;
    });
  }
  return workerP;
}

/** Frees the reader's memory (it's big) when no transcript is being made. */
export async function releaseReader() {
  const w = await workerP?.catch(() => null);
  workerP = null;
  await w?.terminate();
}

/**
 * Draws a picture for reading: a sensible size, in grey, and with light-on-dark text
 * (white words in a coloured bubble) turned dark-on-light, which the reader handles far better.
 */
function prepare(src: CanvasImageSource, w: number, h: number): HTMLCanvasElement {
  const scale = Math.min(2, Math.max(1, 1400 / w), 4000 / h);
  const cw = Math.round(w * scale);
  const ch = Math.round(h * scale);
  const c = document.createElement('canvas');
  c.width = cw;
  c.height = ch;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(src, 0, 0, cw, ch);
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
  const r = Math.max(4, Math.round(9 * scale));
  // how light a coloured bubble becomes once turned around: stretched to white afterwards,
  // because the reader works best with plain white behind the letters
  const hist = new Uint32Array(256);
  for (let p = 0; p < sat.length; p++) if (sat[p] > 60) hist[255 - lum[p]]++;
  let total = 0;
  for (const h of hist) total += h;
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
  const R = Math.round(40 * scale);
  const dark = sums((p) => lum[p] < 110);
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const p = y * cw + x;
      // (shrunk a few pixels more, so the bubble's soft edge isn't kept as a line around the text)
      const [g1, n1] = box(grownSum, x, y, r + Math.max(2, Math.round(3 * scale)));
      const inBubble = g1 === n1;
      const [d2, n2] = box(dark, x, y, R);
      const darkArea = d2 > n2 * 0.6;
      let v = lum[p];
      if (inBubble) v = Math.min(255, ((255 - lum[p]) * 255) / bubbleBg);
      else if (grown[p] || sat[p] > 60) v = 255; // a bubble's coloured rim (blurry in videos): not text
      else if (darkArea) v = 255 - lum[p];
      const o = p * 4;
      d[o] = d[o + 1] = d[o + 2] = v;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

async function readCanvas(c: HTMLCanvasElement, onLoading?: (p: number) => void): Promise<ReadLine[]> {
  const w = await getWorker(onLoading);
  const { data } = await w.recognize(c, {}, { blocks: true, text: false });
  const lines: ReadLine[] = [];
  for (const b of data.blocks ?? []) for (const p of b.paragraphs) for (const l of p.lines) {
    lines.push({ text: l.text, confidence: l.confidence, ...l.bbox });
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
  const c = prepare(bmp, bmp.width, bmp.height);
  bmp.close();
  onProgress?.({ stage: 'reading', done: 0.3, label: 'Reading the text…' });
  const lines = await readCanvas(c, (p) => onProgress?.({ stage: 'loading', done: p * 0.3, label: 'Getting the text reader ready…' }));
  return classify(layoutLines(lines, c.width, c.height));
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

function seek(v: HTMLVideoElement, t: number) {
  return new Promise<void>((res, rej) => {
    const done = () => {
      v.removeEventListener('seeked', done);
      v.removeEventListener('error', fail);
      res();
    };
    const fail = () => rej(new Error('This video can’t be played on this device.'));
    v.addEventListener('seeked', done);
    v.addEventListener('error', fail, { once: true });
    v.currentTime = t;
  });
}

/** Where a screen recording's reading got to, so it can carry on after Kitt was closed. */
export interface VideoProgress {
  t: number;
  messages: TranscriptMsg[];
}

/**
 * Reads a screen recording frame by frame. Every frame is looked at (cheaply) to follow the
 * scrolling; a frame is read in full whenever a third of a screen of new text has come in,
 * when the screen settles after moving, or when it changes to something new. Each message
 * is read several times as it passes, and the surest reading is kept.
 */
export async function readVideo(
  blob: Blob,
  onProgress?: (p: Progress) => void,
  signal?: AbortSignal,
  resume?: VideoProgress,
  onSave?: (p: VideoProgress) => void,
): Promise<Transcript> {
  onProgress?.({ stage: 'loading', done: 0, label: 'Getting the text reader ready…' });
  await getWorker((p) => onProgress?.({ stage: 'loading', done: p * 0.05, label: 'Getting the text reader ready…' }));
  const url = URL.createObjectURL(blob);
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.src = url;
  const small = document.createElement('canvas');
  small.width = TW;
  small.height = TH;
  try {
    await new Promise<void>((res, rej) => {
      v.onloadeddata = () => res();
      v.onerror = () => rej(new Error('This video can’t be played on this device.'));
    });
    const dur = Number.isFinite(v.duration) ? v.duration : 0;
    const STEP = 1 / 30; // every frame of a 30 fps recording
    let all: TranscriptMsg[] = resume?.messages ?? [];
    let prev: Uint8ClampedArray | null = null;
    let moved = 0; // rows scrolled since the last full reading
    let movedSinceRead = false;
    let still = 0;
    let sinceRead = 0;
    let reads = 0;
    let lastSave = 0;
    const read = async (t: number) => {
      reads++;
      onProgress?.({ stage: 'reading', done: 0.05 + 0.95 * (t / Math.max(dur, 0.01)), label: `Reading… (${Math.round((100 * t) / Math.max(dur, 0.01))}%)` });
      const c = prepare(v, v.videoWidth, v.videoHeight);
      const lines = await readCanvas(c);
      all = mergeFrame(all, layoutLines(lines, c.width, c.height, { cutEdges: true }));
      moved = 0;
      movedSinceRead = false;
      still = 0;
      sinceRead = 0;
      onSave?.({ t, messages: all });
      lastSave = t;
    };
    for (let t = resume?.t ?? 0; t <= dur + 1e-3; t += STEP) {
      if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
      const at = Math.min(t, Math.max(0, dur - 0.02));
      await seek(v, at);
      const th = thumb(v, small);
      sinceRead++;
      let readNow = prev === null;
      if (prev) {
        const { shift, err } = shiftBetween(prev, th);
        moved += shift;
        if (shift !== 0 || err > 6) {
          movedSinceRead = true;
          still = 0;
        } else still++;
        readNow =
          Math.abs(moved) >= TH * 0.3 || // a third of a screen of new text
          err > 22 || // a different screen altogether
          (movedSinceRead && still >= 4) || // it settled after scrolling
          (movedSinceRead && sinceRead >= 45); // don't go long without a look
      }
      prev = th;
      if (readNow) await read(at);
      else if (at - lastSave > 3) {
        onSave?.({ t: at, messages: all });
        lastSave = at;
      }
      if (Math.round(t / STEP) % 15 === 0) {
        onProgress?.({ stage: 'reading', done: 0.05 + 0.95 * (at / Math.max(dur, 0.01)), label: `Reading… (${Math.round((100 * at) / Math.max(dur, 0.01))}%)` });
      }
    }
    if (movedSinceRead || reads === 0) await read(Math.max(0, dur - 0.02));
    // (a chat's name is only trusted from a still screenshot)
    return { ...classify(all), title: undefined };
  } finally {
    URL.revokeObjectURL(url);
    v.removeAttribute('src');
  }
}
