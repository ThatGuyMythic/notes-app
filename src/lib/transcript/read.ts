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
      const [g1, n1] = box(grownSum, x, y, r);
      const inBubble = g1 === n1;
      const [d2, n2] = box(dark, x, y, R);
      const darkArea = d2 > n2 * 0.6;
      let v = lum[p];
      if (inBubble) v = Math.min(255, ((255 - lum[p]) * 255) / bubbleBg);
      else if (sat[p] > 60) v = 255; // a bubble's coloured rim: not text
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

/** A small grey thumbnail, to tell whether the screen changed between two moments. */
function thumb(v: HTMLVideoElement): Uint8ClampedArray {
  const c = document.createElement('canvas');
  c.width = 24;
  c.height = 48;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(v, 0, 0, 24, 48);
  const d = g.getImageData(0, 0, 24, 48).data;
  const out = new Uint8ClampedArray(24 * 48);
  for (let i = 0; i < out.length; i++) out[i] = (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 3;
  return out;
}

function changed(a: Uint8ClampedArray | null, b: Uint8ClampedArray) {
  if (!a) return true;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length > 3;
}

function seek(v: HTMLVideoElement, t: number) {
  return new Promise<void>((res, rej) => {
    const done = () => {
      v.removeEventListener('seeked', done);
      res();
    };
    v.addEventListener('seeked', done);
    v.addEventListener('error', () => rej(new Error('This video can’t be played on this device.')), { once: true });
    v.currentTime = t;
  });
}

/**
 * Reads a screen recording: looks at it a few times a second, reads each new screen
 * (skipping ones that didn't change), and stitches the messages together without repeats.
 */
export async function readVideo(blob: Blob, onProgress?: (p: Progress) => void, signal?: AbortSignal): Promise<Transcript> {
  onProgress?.({ stage: 'loading', done: 0, label: 'Getting the text reader ready…' });
  await getWorker((p) => onProgress?.({ stage: 'loading', done: p * 0.15, label: 'Getting the text reader ready…' }));
  const url = URL.createObjectURL(blob);
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.src = url;
  try {
    await new Promise<void>((res, rej) => {
      v.onloadeddata = () => res();
      v.onerror = () => rej(new Error('This video can’t be played on this device.'));
    });
    const dur = Number.isFinite(v.duration) ? v.duration : 0;
    const step = Math.max(0.5, dur / 80); // at most about 80 looks
    let all: TranscriptMsg[] = [];
    let last: Uint8ClampedArray | null = null;
    let screens = 0;
    for (let t = 0; t <= dur + 0.01; t += step) {
      if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
      await seek(v, Math.min(t, Math.max(0, dur - 0.05)));
      const th = thumb(v);
      if (!changed(last, th)) continue;
      last = th;
      screens++;
      onProgress?.({ stage: 'reading', done: 0.15 + 0.85 * (t / Math.max(dur, 0.01)), label: `Reading screen ${screens}…` });
      const c = prepare(v, v.videoWidth, v.videoHeight);
      const lines = await readCanvas(c);
      all = mergeFrame(all, layoutLines(lines, c.width, c.height, { cutEdges: true }));
    }
    // (a chat's name is only trusted from a still screenshot)
    return { ...classify(all), title: undefined };
  } finally {
    URL.revokeObjectURL(url);
    v.removeAttribute('src');
  }
}
