// Finding the parts of a chat screen: message bubbles, pictures/links (media), and the small
// labels between them (dates). Works on plain pixel arrays so it can be tested on its own.

export type BlockKind = 'bubble' | 'media' | 'label';

export interface Block {
  kind: BlockKind;
  x: number;
  y: number;
  w: number;
  h: number;
  /** the bubble's own colour */
  fill: [number, number, number];
}

const q = (v: number) => v >> 3;

/**
 * The screen's background colour: the most common colour at its very edges (bubbles keep a
 * small gap from the sides; a big bubble can fill most of the middle).
 */
export function backgroundOf(rgba: Uint8ClampedArray, w: number, h: number): [number, number, number] {
  const counts = new Map<number, number>();
  let best = 0;
  let bestN = 0;
  const edge = Math.max(2, Math.round(w * 0.012));
  for (let i = 0; i < w * h; i++) {
    const x = i % w;
    if (x >= edge && x < w - edge) {
      i += w - 2 * edge - 1;
      continue;
    }
    const o = i * 4;
    const k = (q(rgba[o]) << 10) | (q(rgba[o + 1]) << 5) | q(rgba[o + 2]);
    const n = (counts.get(k) ?? 0) + 1;
    counts.set(k, n);
    if (n > bestN) {
      bestN = n;
      best = k;
    }
  }
  return [((best >> 10) << 3) + 4, (((best >> 5) & 31) << 3) + 4, ((best & 31) << 3) + 4];
}

const dist = (r: number, g: number, b: number, c: readonly number[]) => Math.max(Math.abs(r - c[0]), Math.abs(g - c[1]), Math.abs(b - c[2]));

/**
 * The blocks on a chat screen (an area of it, already cut free of the app's top bar and
 * typing box). `w` is small (about 540) for speed.
 */
export function findBlocks(rgba: Uint8ClampedArray, w: number, h: number): Block[] {
  const bg = backgroundOf(rgba, w, h);
  const n = w * h;
  // everything that isn't background, joined into pieces
  const parent = new Int32Array(n).fill(-1);
  const find = (a: number) => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  const join = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const o = i * 4;
      if (dist(rgba[o], rgba[o + 1], rgba[o + 2], bg) <= 14) continue;
      parent[i] = i;
      if (x > 0 && parent[i - 1] >= 0) join(i, i - 1);
      if (y > 0) {
        if (parent[i - w] >= 0) join(i, i - w);
        if (x > 0 && parent[i - w - 1] >= 0) join(i, i - w - 1);
        if (x < w - 1 && parent[i - w + 1] >= 0) join(i, i - w + 1);
      }
    }
  }
  interface Piece {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    n: number;
    cols: Map<number, number>;
  }
  const pieces = new Map<number, Piece>();
  for (let i = 0; i < n; i++) {
    if (parent[i] < 0) continue;
    const r = find(i);
    const x = i % w;
    const y = (i / w) | 0;
    let p = pieces.get(r);
    if (!p) pieces.set(r, (p = { x0: x, y0: y, x1: x, y1: y, n: 0, cols: new Map() }));
    if (x < p.x0) p.x0 = x;
    if (x > p.x1) p.x1 = x;
    if (y > p.y1) p.y1 = y;
    p.n++;
    if ((x & 1) === 0 && (y & 1) === 0) {
      const o = i * 4;
      const k = (((rgba[o] / 10) | 0) << 10) | (((rgba[o + 1] / 10) | 0) << 5) | ((rgba[o + 2] / 10) | 0);
      p.cols.set(k, (p.cols.get(k) ?? 0) + 1);
    }
  }
  const big: Block[] = [];
  const small: { x0: number; y0: number; x1: number; y1: number }[] = [];
  for (const p of pieces.values()) {
    const bw = p.x1 - p.x0 + 1;
    const bh = p.y1 - p.y0 + 1;
    if (bw < w * 0.045 && bh > w * 0.12) continue; // a scroll bar
    if (bw * bh < w * w * 0.0006) {
      if (bw * bh >= 4) small.push(p);
      continue;
    }
    let fk = 0;
    let fn = 0;
    let total = 0;
    for (const [k, c] of p.cols) {
      total += c;
      if (c > fn) {
        fn = c;
        fk = k;
      }
    }
    const fill: [number, number, number] = [(fk >> 10) * 10 + 5, ((fk >> 5) & 31) * 10 + 5, (fk & 31) * 10 + 5];
    // how much of it is (near) that one colour
    let near = 0;
    for (const [k, c] of p.cols) {
      const col = [(k >> 10) * 10 + 5, ((k >> 5) & 31) * 10 + 5, (k & 31) * 10 + 5];
      if (dist(col[0], col[1], col[2], fill) < 14) near += c;
    }
    const nearFrac = near / Math.max(1, total);
    const dense = p.n / (bw * bh);
    const box = { x: p.x0, y: p.y0, w: bw, h: bh, fill };
    if (dense > 0.75 && nearFrac >= 0.55) big.push({ kind: 'bubble', ...box });
    else if (bw * bh >= (w * 0.12) ** 2 && dense > 0.5) big.push({ kind: 'media', ...box });
    else if (bh < w * 0.07 && bw < w * 0.7) small.push(p);
  }
  // pieces of one picture (dark parts can split it up) belong together
  const media = big.filter((b) => b.kind === 'media');
  let merged = true;
  while (merged) {
    merged = false;
    for (let i = 0; i < media.length && !merged; i++)
      for (let j = i + 1; j < media.length && !merged; j++) {
        const a = media[i];
        const b = media[j];
        const xo = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
        const gap = Math.max(a.y, b.y) - Math.min(a.y + a.h, b.y + b.h);
        if (xo > 0 && gap < w * 0.02) {
          const x = Math.min(a.x, b.x);
          const y = Math.min(a.y, b.y);
          media[i] = { ...a, x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
          media.splice(j, 1);
          merged = true;
        }
      }
  }
  const blocks: Block[] = [...big.filter((b) => b.kind === 'bubble'), ...media];
  const inside = (p: { x0: number; y0: number; x1: number; y1: number }) =>
    blocks.some((b) => p.x0 >= b.x - 2 && p.x1 <= b.x + b.w + 2 && p.y0 >= b.y - 2 && p.y1 <= b.y + b.h + 2);
  // loose letters straight on the background, joined into lines: labels (dates, times)
  const letters = small.filter((p) => !inside(p)).sort((a, b) => a.y0 - b.y0);
  const lines: { x0: number; y0: number; x1: number; y1: number }[] = [];
  for (const l of letters) {
    const hit = lines.find((m) => {
      const ov = Math.min(m.y1, l.y1) - Math.max(m.y0, l.y0);
      const gap = Math.max(m.x0, l.x0) - Math.min(m.x1, l.x1);
      return ov > 0.4 * Math.min(m.y1 - m.y0 + 1, l.y1 - l.y0 + 1) && gap < w * 0.05;
    });
    if (hit) {
      hit.x0 = Math.min(hit.x0, l.x0);
      hit.x1 = Math.max(hit.x1, l.x1);
      hit.y0 = Math.min(hit.y0, l.y0);
      hit.y1 = Math.max(hit.y1, l.y1);
    } else lines.push({ ...l });
  }
  for (const l of lines) {
    const lw = l.x1 - l.x0 + 1;
    const lh = l.y1 - l.y0 + 1;
    const cx = (l.x0 + l.x1) / 2;
    if (lw < w * 0.08 || lh < 4) continue;
    if (Math.abs(cx - w / 2) < w * 0.12 && lw < w * 0.8) blocks.push({ kind: 'label', x: l.x0, y: l.y0, w: lw, h: lh, fill: bg });
  }
  return blocks.sort((a, b) => a.y - b.y);
}

/** Which side a bubble is on. */
export function sideOfBlock(b: { x: number; w: number }, width: number): 'left' | 'right' {
  return b.x / width <= 1 - (b.x + b.w) / width ? 'left' : 'right';
}

/**
 * How far the picture moved down (positive) or up between two grey frames of the same
 * size, and how different they still are once lined up (lower is surer).
 */
export function shiftOf(prev: Uint8Array, cur: Uint8Array, w: number, h: number, guess = 0): { dy: number; err: number } {
  const errAt = (dy: number, step: number) => {
    const rows = h - Math.abs(dy);
    if (rows < h / 3) return Infinity;
    let s = 0;
    let c = 0;
    const a0 = dy >= 0 ? 0 : -dy; // row in prev
    const b0 = dy >= 0 ? dy : 0; // the same row in cur
    for (let r = 0; r < rows; r += 2) {
      const pa = (a0 + r) * w;
      const pb = (b0 + r) * w;
      for (let x = r % (2 * step); x < w; x += step) {
        s += Math.abs(prev[pa + x] - cur[pb + x]);
        c++;
      }
    }
    return s / Math.max(1, c);
  };
  let best = { dy: guess, err: errAt(guess, 2) };
  for (let d = -6; d <= 6; d++) {
    const e = errAt(guess + d, 2);
    if (e < best.err) best = { dy: guess + d, err: e };
  }
  // a clear low point near where it was heading: take it
  if (best.err < 3 || (best.err < 9 && Math.abs(best.dy - guess) < 6)) return best;
  // look everywhere (roughly, then closely)
  let rough = { dy: guess, err: Infinity };
  for (let dy = -Math.floor(h / 2); dy <= Math.floor(h / 2); dy++) {
    const e = errAt(dy, 6);
    if (e < rough.err) rough = { dy, err: e };
  }
  best = { dy: rough.dy, err: errAt(rough.dy, 2) };
  for (let d = -2; d <= 2; d++) {
    const e = errAt(rough.dy + d, 2);
    if (e < best.err) best = { dy: rough.dy + d, err: e };
  }
  return best;
}

/**
 * Where the app's own bars are, from grey frames spread through a recording (they don't
 * move while the chat scrolls). Returns the chat's top and bottom as parts of the height,
 * and `low`: the bottom when a floating button (like a jump-to-latest arrow) is showing.
 */
export function chromeOf(frames: Uint8Array[], w: number, h: number): { top: number; bottom: number; low: number; moved: boolean } {
  const changed = new Uint32Array(w * h);
  let moved = false;
  for (let f = 1; f < frames.length; f++) {
    const a = frames[f - 1];
    const b = frames[f];
    let diff = 0;
    for (let i = 0; i < w * h; i++)
      if (Math.abs(a[i] - b[i]) > 24) {
        changed[i]++;
        diff++;
      }
    if (diff > w * h * 0.05) moved = true;
  }
  if (!moved) return { top: 0.1, bottom: 0.88, low: 0.88, moved };
  // a row is part of the chat when nearly all of it changes at some point
  const still = (r: number) => {
    let s = 0;
    for (let x = 0; x < w; x++) if (changed[r * w + x] === 0) s++;
    return s / w;
  };
  const rowsStill = Array.from({ length: h }, (_, r) => still(r));
  // the longest run of moving rows
  let bestA = 0;
  let bestB = 0;
  let a = -1;
  for (let r = 0; r <= h; r++) {
    const moving = r < h && rowsStill[r] < 0.5;
    if (moving && a < 0) a = r;
    if (!moving && a >= 0) {
      if (r - a > bestB - bestA) {
        bestA = a;
        bestB = r;
      }
      a = -1;
    }
  }
  // inside it, rows partly held by something that doesn't move and isn't background:
  // a floating button (like jump-to-latest)
  const f0 = frames[0];
  const hist = new Uint32Array(256);
  for (let i = 0; i < f0.length; i += 3) hist[f0[i]]++;
  let bgv = 0;
  for (let v = 1; v < 256; v++) if (hist[v] > hist[bgv]) bgv = v;
  const overlay = (r: number) => {
    let s = 0;
    for (let x = 0; x < w; x++) {
      const i = r * w + x;
      if (changed[i] === 0 && Math.abs(f0[i] - bgv) > 20) s++;
    }
    return s / w;
  };
  let low = bestB;
  for (let r = bestB - 1; r > bestA + (bestB - bestA) * 0.6; r--) if (overlay(r) > 0.03) low = r;
  return { top: bestA / h, bottom: bestB / h, low: Math.min(low, bestB) / h, moved };
}

// ---- dates ------------------------------------------------------------------------

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

const dayOnly = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());

/**
 * The day a chat label means ("Friday, Dec 4 · 6:01 PM", "Yesterday", "2:36 PM" for today…),
 * counted from `today` (when the recording was made). Null when it isn't a date.
 */
export function dayOf(label: string, today: Date): Date | null {
  const t = ` ${label.toLowerCase().replace(/[^a-z0-9:/ ]+/g, ' ')} `;
  const ref = dayOnly(today);
  const fix = (m: number, d: number, y?: number) => {
    if (d < 1 || d > 31) return null;
    if (y !== undefined) return new Date(y < 100 ? 2000 + y : y, m, d);
    let out = new Date(ref.getFullYear(), m, d);
    if (out.getTime() > ref.getTime() + 864e5) out = new Date(ref.getFullYear() - 1, m, d);
    return out;
  };
  // a year (not a misread time like "2:24" → "224")
  const year = t.match(/\b(20\d\d)\b(?!\s*(am|pm))/);
  let m = t.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s*(\d{1,2})\b/);
  if (m) return fix(MONTHS.indexOf(m[1]), +m[2], year ? +year[1] : undefined);
  m = t.match(/\b(\d{1,2})\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/);
  if (m) return fix(MONTHS.indexOf(m[2]), +m[1], year ? +year[1] : undefined);
  m = t.match(/\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/);
  if (m) return fix(+m[1] - 1, +m[2], +m[3]);
  if (/\byesterday\b/.test(t)) return new Date(ref.getTime() - 864e5);
  if (/\btoday\b/.test(t)) return ref;
  const wd = t.match(/\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*\b/);
  if (wd) {
    const want = DAYS.indexOf(wd[1]);
    let back = (ref.getDay() - want + 7) % 7;
    if (back === 0) back = 7;
    return new Date(ref.getTime() - back * 864e5);
  }
  // just a time: today
  if (/^\s*\d{1,2}\s*:\s*\d{2}\s*(am|pm)?\s*$/.test(t)) return ref;
  return null;
}

/** The time in a label, in minutes after midnight (null if there isn't a whole one). */
export function timeOf(label: string): number | null {
  const m = label.toLowerCase().match(/\b(\d{1,2})\s*[:.]\s*(\d{2})\s*([ap])?/);
  if (!m) return null;
  let h = +m[1];
  const min = +m[2];
  if (h > 23 || min > 59) return null;
  if (m[3] === 'p' && h < 12) h += 12;
  if (m[3] === 'a' && h === 12) h = 0;
  return h * 60 + min;
}

/** A label that is only a time ("2:36 PM"). */
export const isBareTime = (label: string) => /^\W*\d{1,2}\s*[:.]\s*\d{2}\s*([ap]\.?\s*m?\.?)?\W*$/i.test(label.trim());

/**
 * Day lines for a conversation's labels, oldest first. Chat apps put the day on the first
 * label of a day and often just the time on later ones that day, and only the time on
 * today's labels. Gives each label's day, or null when it can't be told.
 */
export function daysOfLabels(labels: string[], today: Date): (Date | null)[] {
  const n = labels.length;
  const bare = labels.map(isBareTime);
  const written = labels.map((l) => /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s*\d|\d\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|\d\/\d/i.test(l));
  const day = labels.map((l, i) => (bare[i] ? null : dayOf(l, today)));
  // Days only go forward through a conversation. Keep the biggest set of labels that agree
  // (written-out dates count a little more: "Friday" alone may be a cut-off "Friday, Nov 20"),
  // and drop the rest as misread.
  const idx = day.map((d, i) => (d ? i : -1)).filter((i) => i >= 0);
  // (a written date over a year old counts for little: usually a misread)
  const weight = (i: number) => (!written[i] ? 1 : day[i]!.getTime() < today.getTime() - 400 * 864e5 ? 0.5 : 1.2);
  const best: number[] = idx.map(weight);
  const from = idx.map(() => -1);
  for (let a = 0; a < idx.length; a++)
    for (let b = 0; b < a; b++)
      if (day[idx[b]]!.getTime() <= day[idx[a]]!.getTime() && best[b] + weight(idx[a]) > best[a]) {
        best[a] = best[b] + weight(idx[a]);
        from[a] = b;
      }
  const ok = new Set<number>();
  let k = best.indexOf(Math.max(-1, ...best));
  while (k >= 0) {
    ok.add(idx[k]);
    k = from[k];
  }
  const out: (Date | null)[] = [];
  let cur: Date | null = null;
  let curTime = -1;
  for (let i = 0; i < n; i++) {
    const t = timeOf(labels[i]);
    if (!bare[i]) {
      const d = ok.has(i) ? day[i] : null;
      if (d) {
        // the same day again with its time cut off: the time so far still holds
        const same = cur !== null && (cur as Date).getTime() === d.getTime();
        curTime = t ?? (same ? curTime : 0);
        cur = d;
      }
      out.push(d);
      continue;
    }
    if (t === null) {
      out.push(null);
      continue;
    }
    if (cur && t >= curTime) {
      curTime = t;
      out.push(cur);
      continue;
    }
    // an earlier time than the last label: a new day. With no dated label after it, it's today.
    let laterDated = false;
    for (let j = i + 1; j < n; j++) if (ok.has(j)) laterDated = true;
    if (laterDated) {
      cur = null;
      curTime = t;
      out.push(null);
      continue;
    }
    cur = dayOnly(today);
    curTime = t;
    out.push(cur);
  }
  return out;
}

/** "Friday, December 4, 2026" */
export const dayText = (d: Date) => `${DAY_NAMES[d.getDay()]}, ${MONTH_NAMES[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;

/** A message that is only a web address. */
export function isJustLink(text: string): boolean {
  const s = text.trim();
  if (!/(https?:|www\.|\.(com|net|org|app|be|ly|co)\/)/i.test(s)) return false;
  const words = s.split(/\s+/);
  const linky = words.filter((x) => /[./:]/.test(x) && x.length > 6);
  return linky.join('').length >= s.replace(/\s+/g, '').length * 0.7;
}
