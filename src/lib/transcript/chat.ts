// Reading a chat (a screen recording or a screenshot) bubble by bubble.
//
// A recording is followed frame by frame to know how far the chat has scrolled, so every
// bubble has one fixed place in the whole conversation. Each bubble is read once, at full
// size, from the clearest frame it was completely on screen in; pictures and links become
// "(unreadable sent …)", and the date labels between messages become day lines.
import type { Transcript, TranscriptMsg } from './layout';
import { similarity, tidy } from './layout';
import { chromeOf, daysOfLabels, dayText, findBlocks, isJustLink, shiftOf, sideOfBlock, type Block } from './bubbles';
import { eachFrame, sampleFrames } from './frames';
import { readBlock, readersReady } from './read';
import type { Progress } from './read';

export const UNREADABLE_IMAGE = '(unreadable sent image)';
export const UNREADABLE_LINK = '(unreadable sent link)';
const READ_SCALE = (globalThis as { __readScale?: number }).__readScale ?? 0.66;

type RGB = [number, number, number];
const dist = (a: ArrayLike<number>, b: ArrayLike<number>) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));

function canvas(w: number, h: number) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  return c;
}

/** The most common colour, and the most common one far from it (the writing). */
function coloursOf(d: Uint8ClampedArray): { fill: RGB; ink: RGB } {
  const count = (keep: (o: number) => boolean) => {
    const m = new Map<number, number>();
    let bk = 0;
    let bn = 0;
    for (let o = 0; o < d.length; o += 12) {
      if (!keep(o)) continue;
      const k = ((d[o] >> 3) << 10) | ((d[o + 1] >> 3) << 5) | (d[o + 2] >> 3);
      const n = (m.get(k) ?? 0) + 1;
      m.set(k, n);
      if (n > bn) {
        bn = n;
        bk = k;
      }
    }
    return [((bk >> 10) << 3) + 4, (((bk >> 5) & 31) << 3) + 4, ((bk & 31) << 3) + 4] as RGB;
  };
  const fill = count(() => true);
  const fl = fill[0] * 0.3 + fill[1] * 0.59 + fill[2] * 0.11;
  // the writing: far from the bubble's colour, on the light side if the bubble is dark
  const ink = count((o) => {
    const l = d[o] * 0.3 + d[o + 1] * 0.59 + d[o + 2] * 0.11;
    return dist([d[o], d[o + 1], d[o + 2]], fill) > 70 && (fl < 128 ? l > fl : l < fl);
  });
  return { fill, ink };
}

/**
 * A bubble made ready for reading: emoji and reaction badges painted out, a quoted message
 * (a reply's preview) cut off the top, and the writing turned black on white.
 */
function prepBubble(src0: HTMLCanvasElement): { c: HTMLCanvasElement; picture: boolean; whole?: boolean } | null {
  // phone writing is big in a full-size recording; two thirds is still plenty and much quicker
  const sc = src0.width > 500 ? READ_SCALE : 1;
  const src = sc === 1 ? src0 : canvas(src0.width * sc, src0.height * sc);
  if (src !== src0) src.getContext('2d')!.drawImage(src0, 0, 0, src.width, src.height);
  const w = src.width;
  const h = src.height;
  const img = src.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, w, h);
  const d = img.data;
  const { fill, ink } = coloursOf(d);
  // outside the bubble's rounded corners (and its tail) is background: make it bubble colour
  const outside = [d[0], d[1], d[2]];
  if (dist(outside, fill) > 20) {
    for (let y = 0; y < h; y++) {
      for (const dir of [1, -1]) {
        for (let x = dir === 1 ? 0 : w - 1, n = 0; x >= 0 && x < w && n < w / 3; x += dir, n++) {
          const o = (y * w + x) * 4;
          if (dist([d[o], d[o + 1], d[o + 2]], fill) < 30) break;
          d[o] = fill[0];
          d[o + 1] = fill[1];
          d[o + 2] = fill[2];
        }
      }
    }
  }
  // emoji, reaction hearts and thumbs: colourful, and neither bubble nor writing
  for (let o = 0; o < d.length; o += 4) {
    const px = [d[o], d[o + 1], d[o + 2]];
    const sat = Math.max(px[0], px[1], px[2]) - Math.min(px[0], px[1], px[2]);
    if (sat > 60 && dist(px, fill) > 40 && dist(px, ink) > 60) {
      d[o] = fill[0];
      d[o + 1] = fill[1];
      d[o + 2] = fill[2];
    }
  }
  // rows mostly in the bubble's colour (writing rows still are); a quote or a picture isn't
  const plain = new Float32Array(h);
  const x0 = Math.round(w * 0.04);
  const x1 = Math.round(w * 0.96);
  for (let y = 0; y < h; y++) {
    let n = 0;
    let c = 0;
    for (let x = x0; x < x1; x += 2) {
      const o = (y * w + x) * 4;
      const px = [d[o], d[o + 1], d[o + 2]];
      if (dist(px, fill) < 18 || dist(px, ink) < 50) n++;
      c++;
    }
    plain[y] = n / Math.max(1, c);
  }
  let from = 0;
  let picture = false;
  // a run of not-plain rows near the top: cut it (and everything above it)
  let y = 0;
  while (y < h * 0.4 && plain[y] >= 0.6) y++;
  if (y < h * 0.4) {
    let e = y;
    while (e < h && plain[e] < 0.6) e++;
    const run = e - y;
    if (run > h * 0.12 && e < h * 0.92) {
      from = e;
      picture = run > h * 0.45;
    } else if (run >= h * 0.92) return { c: src, picture: true, whole: true };
  }
  const H = h - from;
  if (H < 8) return null;
  // black writing on white, with a margin
  const fl = fill[0] * 0.3 + fill[1] * 0.59 + fill[2] * 0.11;
  const il = ink[0] * 0.3 + ink[1] * 0.59 + ink[2] * 0.11;
  const span = Math.abs(fl - il) < 30 ? (fl < 128 ? 200 : -200) : fl - il;
  const pad = 20;
  const out = canvas(w + pad * 2, H + pad * 2);
  const og = out.getContext('2d', { willReadFrequently: true })!;
  const o2 = og.createImageData(out.width, out.height);
  o2.data.fill(255);
  for (let yy = 0; yy < H; yy++) {
    for (let x = 0; x < w; x++) {
      const o = ((yy + from) * w + x) * 4;
      const l = d[o] * 0.3 + d[o + 1] * 0.59 + d[o + 2] * 0.11;
      const v = Math.max(0, Math.min(255, Math.round(((l - il) / span) * 255)));
      const p = ((yy + pad) * out.width + x + pad) * 4;
      o2.data[p] = o2.data[p + 1] = o2.data[p + 2] = v;
    }
  }
  og.putImageData(o2, 0, 0);
  return { c: out, picture };
}

/** A label (date or time) made ready: dark on light, a bit bigger. */
function prepLabel(src: HTMLCanvasElement): HTMLCanvasElement {
  const s = 2;
  const pad = 12;
  const out = canvas(src.width * s + pad * 2, src.height * s + pad * 2);
  const g = out.getContext('2d', { willReadFrequently: true })!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, out.width, out.height);
  g.drawImage(src, pad, pad, src.width * s, src.height * s);
  const img = g.getImageData(0, 0, out.width, out.height);
  const d = img.data;
  // the background is what's at the edge
  const bgl = d[0] * 0.3 + d[1] * 0.59 + d[2] * 0.11;
  const inner = g.getImageData(pad, pad, 2, 2).data;
  const edge = inner[0] * 0.3 + inner[1] * 0.59 + inner[2] * 0.11;
  const flip = edge < 128;
  for (let o = 0; o < d.length; o += 4) {
    let l = d[o] * 0.3 + d[o + 1] * 0.59 + d[o + 2] * 0.11;
    if (flip) l = 255 - l;
    d[o] = d[o + 1] = d[o + 2] = l;
  }
  void bgl;
  g.putImageData(img, 0, 0);
  return out;
}

/** The chat's name from the app's top bar (the other person). */
async function titleOf(top: HTMLCanvasElement): Promise<string | undefined> {
  if (top.height < 10) return undefined;
  const c = prepLabel(top);
  const lines = await readBlock(c, '11').catch(() => []);
  const words = lines
    .map((l) => l.text.replace(/^[^\p{L}]+|[^\p{L}.!'’ -]+$/gu, '').trim())
    .filter((t) => (t.match(/\p{L}/gu) ?? []).length >= 2 && !/\d:\d/.test(t));
  words.sort((a, b) => b.length - a.length);
  const t = words[0]?.slice(0, 40);
  return t || undefined;
}

// ---- what was found ---------------------------------------------------------------

interface Item {
  kind: Block['kind'];
  seg: number;
  /** where it is in the whole conversation (full-size pixels; smaller = further up) */
  y: number;
  x: number;
  w: number;
  h: number;
  side: 'left' | 'right';
  /** how fast the chat was moving when it was copied (slower = clearer) */
  motion: number;
  crop?: HTMLCanvasElement;
  /** for a bubble taller than the screen: its parts, each where it was */
  parts?: {
    y: number;
    crop: HTMLCanvasElement;
    cutTop: boolean;
    cutBottom: boolean;
  }[];
  complete: boolean;
  lastSeen: number;
  fill?: RGB;
  sent?: Promise<void>;
  text?: string;
  confidence?: number;
}

async function readItem(it: Item) {
  if (it.kind === 'media') return;
  if (it.kind === 'label') {
    if (!it.crop) return;
    const lines = await readBlock(prepLabel(it.crop), '7');
    const text = lines.map((l) => l.text).join(' ');
    it.text = text;
    it.crop = undefined;
    return;
  }
  const readOne = async (c: HTMLCanvasElement) => {
    const p = prepBubble(c);
    if (!p) return { lines: [], picture: false };
    if (p.whole) return { lines: [], picture: true };
    return { lines: await readBlock(p.c, '6'), picture: p.picture };
  };
  if (it.parts?.length) {
    // a long message: each part's whole lines, put in place, overlaps counted once
    const all: { y: number; h: number; text: string; confidence: number }[] = [];
    for (const part of it.parts) {
      const r = await readOne(part.crop);
      const ph = part.crop.height;
      const sc = part.crop.width > 500 ? READ_SCALE : 1;
      for (const l of r.lines) {
        const y0 = (l.y0 - 20) / sc;
        const y1 = (l.y1 - 20) / sc;
        if (part.cutTop && y0 < 8) continue;
        if (part.cutBottom && y1 > ph - 8) continue;
        all.push({
          y: part.y + y0,
          h: y1 - y0,
          text: l.text,
          confidence: l.confidence,
        });
      }
    }
    all.sort((a, b) => a.y - b.y);
    const kept: typeof all = [];
    for (const l of all) {
      const prev = kept[kept.length - 1];
      if (prev && Math.abs(prev.y - l.y) < Math.max(prev.h, l.h) * 0.6) {
        if (l.confidence > prev.confidence) kept[kept.length - 1] = l;
      } else kept.push(l);
    }
    it.text = cleanMessage(kept.map((l) => l.text).join(' '));
    it.confidence = kept.reduce((s, l) => s + l.confidence, 0) / Math.max(1, kept.length);
    it.parts = undefined;
    return;
  }
  if (!it.crop) return;
  const r = await readOne(it.crop);
  const lines = r.lines.filter((l) => l.text && l.confidence > 20);
  it.text = cleanMessage(lines.map((l) => l.text).join(' '));
  it.confidence = lines.reduce((s, l) => s + l.confidence, 0) / Math.max(1, lines.length);
  // hardly anything readable: a picture with a few letters in it (a meme, a sticker)
  if (it.text && (it.confidence ?? 0) < 50) it.text = UNREADABLE_IMAGE;
  if (r.picture) it.text = it.text ? `${UNREADABLE_IMAGE} ${it.text}` : UNREADABLE_IMAGE;
  it.crop = undefined;
}

// marks left where an emoji or a reaction was, and common misreadings in chat words
const MARK = /^([=~*£©®§¢¥€°•·|\\/<>&^_+\-–—"'`,.;:#]{1,3}|\d?[()]|-[#&]-)$/;
const KEEP = /^(<3|:\)|:\(|;\)|:D|:P|xD|\.\.\.|\?+|!+|\?!|!\?)$/i;
const FIX: [RegExp, string][] = [
  [/\bImao(o*)\b/g, 'lmao$1'],
  [/\bIMAO(O*)\b/g, 'LMAO$1'],
  [/\bImfao\b/g, 'lmfao'],
  [/\bIol\b/g, 'lol'],
  [/\bIoI\b/g, 'lol'],
];

/** A bubble's reading, tidied. */
export function cleanMessage(raw: string): string {
  let t = tidy(raw.replace(/\s+/g, ' ').trim());
  const words = t.split(' ');
  while (words.length > 1 && MARK.test(words[words.length - 1]) && !KEEP.test(words[words.length - 1])) words.pop();
  while (words.length > 1 && MARK.test(words[0]) && !KEEP.test(words[0])) words.shift();
  t = words.join(' ');
  for (const [re, to] of FIX) t = t.replace(re, to);
  return t.trim();
}

/** A link preview's text: a title and a web address at the end. */
const isPreview = (t: string) =>
  /(^|\s)(www\.)?[\w-]+\.(com|be|net|org|app|ly|tv|gg|co|io|dev)(\/\S*)?\s*$/i.test(t) || /(^|\s)[\w-]+\.[\w.-]+(\.{3}|…)\s*$/.test(t);
const isLink = (t: string) => isJustLink(t) || /^(https?\s*:|www\s*\.)/i.test(t.trim()) || isPreview(t);

/**
 * Two stretches of a conversation, one after the other, that may overlap where the
 * recording jumped: only the end of the first and the start of the second are compared.
 */
export function joinPieces(a: TranscriptMsg[], b: TranscriptMsg[]): TranscriptMsg[] {
  if (!a.length) return b;
  const tail = a.slice(-40);
  let cut = 0;
  let at = -1; // where in the tail the last match was: the overlap only moves forward
  for (let i = 0; i < Math.min(40, b.length); i++) {
    const m = b[i];
    if (m.text.length < 8) continue; // short ones ("lol", "kk") say nothing about where we are
    const j = tail.findIndex((t, k) => k > at && t.side === m.side && similarity(t.text, m.text) >= 0.85);
    if (j < 0) break;
    at = j;
    cut = i + 1;
  }
  return [...a, ...b.slice(cut)];
}

/** Everything found, in conversation order, as messages. */
function assemble(items: Item[], dir: number, today: Date): TranscriptMsg[] {
  // a chat's bubbles come in one colour per side (theirs, yours); a "bubble" in another
  // colour is a picture (a screenshot someone sent, say)
  const key = (f: RGB) => ((f[0] / 10) | 0) * 10000 + ((f[1] / 10) | 0) * 100 + ((f[2] / 10) | 0);
  const usualFor = (side: 'left' | 'right') => {
    const fills = new Map<number, { f: RGB; n: number }>();
    let total = 0;
    for (const it of items)
      if (it.kind === 'bubble' && it.fill && it.side === side) {
        const e = fills.get(key(it.fill)) ?? { f: it.fill, n: 0 };
        e.n++;
        total++;
        fills.set(key(it.fill), e);
      }
    const usual = [...fills.values()]
      .sort((a, b) => b.n - a.n)
      .filter((e) => e.n >= Math.max(2, total * 0.15))
      .slice(0, 2)
      .map((e) => e.f);
    return { usual, total };
  };
  const sides = { left: usualFor('left'), right: usualFor('right') };
  const odd = (it: Item) => {
    if (it.kind !== 'bubble' || !it.fill) return false;
    const { usual, total } = sides[it.side];
    return total >= 6 && usual.length > 0 && usual.every((f) => dist(f, it.fill!) > 14);
  };
  const segs = new Map<number, Item[]>();
  for (const it of items) {
    if (!segs.has(it.seg)) segs.set(it.seg, []);
    segs.get(it.seg)!.push(it);
  }
  const toMsgs = (list: Item[]) => {
    list.sort((a, b) => a.y - b.y);
    const out: TranscriptMsg[] = [];
    for (const it of list) {
      if (it.kind === 'label') {
        if (it.text)
          out.push({
            side: 'center',
            kind: 'date',
            text: it.text,
            confidence: 100,
          });
        continue;
      }
      if (it.kind === 'media' || odd(it) || it.text === UNREADABLE_IMAGE) {
        out.push({
          side: it.side,
          kind: 'media',
          text: UNREADABLE_IMAGE,
          confidence: 100,
        });
        continue;
      }
      if (!it.text) continue;
      // a stray letter (a bit of an emoji or a badge)
      if (it.text.length === 1 && /[A-Z0-9]/.test(it.text) && (it.confidence ?? 0) < 95) continue;
      if (isLink(it.text)) {
        // a link's preview picture just above it is part of the same link
        const prev = out[out.length - 1];
        if (prev && prev.kind === 'media' && prev.text === UNREADABLE_IMAGE && prev.side === it.side) out.pop();
        out.push({
          side: it.side,
          kind: 'media',
          text: UNREADABLE_LINK,
          confidence: 100,
        });
      } else out.push({ side: it.side, text: it.text, confidence: it.confidence });
    }
    // the same thing tracked twice (scrolled away and back)
    const kept: TranscriptMsg[] = [];
    for (const m of out) {
      const j = kept.length - 1;
      const p = kept[j];
      // the same bubble seen twice (it scrolled away and back): keep the surer reading
      if (p && !m.kind && !p.kind && p.side === m.side && p.text.length > 3 && similarity(p.text, m.text) > 0.75) {
        if ((m.confidence ?? 0) > (p.confidence ?? 0)) kept[j] = m;
        continue;
      }
      // a longer message just seen a few messages back: the screen jumped back over it
      if (!m.kind && m.text.length >= 12 && kept.slice(-6).some((q) => !q.kind && q.side === m.side && similarity(q.text, m.text) > 0.9)) continue;
      kept.push(m);
    }
    return kept;
  };
  // pieces between jumps, older first
  const order = [...segs.keys()].sort((a, b) => (dir >= 0 ? b - a : a - b));
  let all: TranscriptMsg[] = [];
  for (const k of order) all = joinPieces(all, toMsgs(segs.get(k)!));
  // one day line each time the day changes
  const labels = all.filter((m) => m.kind === 'date');
  const days = daysOfLabels(
    labels.map((m) => m.text),
    today,
  );
  const dayFor = new Map(labels.map((m, i) => [m, days[i]]));
  const out: TranscriptMsg[] = [];
  let last = '';
  for (const m0 of all) {
    let m = m0;
    if (m.kind === 'date') {
      const d = dayFor.get(m);
      if (!d) continue;
      const text = dayText(d);
      if (text === last) continue;
      last = text;
      m = { ...m, text };
    }
    out.push({
      side: m.side,
      text: m.text,
      confidence: m.confidence,
      ...(m.kind ? { kind: m.kind } : {}),
    });
  }
  // a day line with nothing after it before the next one
  return out.filter((m, i) => !(m.kind === 'date' && (i === out.length - 1 || out[i + 1].kind === 'date')));
}

// ---- recordings -----------------------------------------------------------------

class NotAChat extends Error {}

export interface ChatSave {
  t: number;
  messages: TranscriptMsg[];
}

/**
 * Reads a chat recording. Resolves null when it doesn't look like a chat (few bubbles), so
 * the general reader can try instead.
 */
export async function readChatVideo(
  blob: Blob,
  today: Date,
  onProgress?: (p: Progress) => void,
  signal?: AbortSignal,
  from = 0,
  onSave?: (s: ChatSave) => void,
): Promise<Transcript | null> {
  onProgress?.({
    stage: 'loading',
    done: 0,
    label: 'Getting the text reader ready…',
  });
  const workers = await readersReady((x) =>
    onProgress?.({
      stage: 'loading',
      done: x * 0.04,
      label: 'Getting the text reader ready…',
    }),
  );
  onProgress?.({
    stage: 'reading',
    done: 0.04,
    label: 'Looking at the video…',
  });
  const TW = 240;
  const sample = await sampleFrames(blob, 24, TW);
  const { vw, vh, dur } = sample;
  const th = sample.h;
  const chrome = chromeOf(sample.frames, TW, th);
  if (!chrome.moved) return null;
  const top = Math.round(chrome.top * vh);
  const bottom = Math.round(chrome.bottom * vh);
  const low = Math.round(chrome.low * vh);
  const title =
    from > 0 ? undefined : await titleOf(cropOf(sample.first, 0, Math.round(vh * 0.035), Math.round(vw * 0.8), Math.max(0, top - Math.round(vh * 0.035))));

  // the small grey copy used to follow the scrolling: the chat area only
  const sTop = Math.round((top * th) / vh);
  const sLow = Math.round((low * th) / vh);
  const sh = Math.max(8, sLow - sTop);
  const small = canvas(TW, th);
  const sg = small.getContext('2d', { willReadFrequently: true })!;
  const DW = Math.min(540, vw);
  const k = vw / DW;
  const det = canvas(DW, Math.ceil((bottom - top) / k));
  const dg = det.getContext('2d', { willReadFrequently: true })!;

  const items: Item[] = [];
  let seg = 0;
  let off = 0;
  let total = 0; // signed: which way the chat moved overall
  let prev: Uint8Array | null = null;
  let guess = 0;
  let moved = Infinity;
  let still = 0;
  let detections = 0;
  let lastSave = 0;
  const jumps: number[][] = [];
  const flying = new Set<Promise<void>>();
  const send = (it: Item) => {
    if (it.sent || it.kind === 'media') return;
    const p = readItem(it)
      .catch(() => {})
      .finally(() => flying.delete(p));
    it.sent = p;
    flying.add(p);
  };

  const tm = { track: 0, detect: 0, wait: 0, frames: 0 };
  const seen = { bubbles: 0, media: 0 };
  const detect = (frame: CanvasImageSource, motion: number, last: boolean) => {
    const d0 = performance.now();
    try {
      detect1(frame, motion, last);
    } finally {
      tm.detect += performance.now() - d0;
    }
  };
  const detect1 = (frame: CanvasImageSource, motion: number, last: boolean) => {
    detections++;
    const areaBottom = last || detections === 1 ? bottom : low;
    const dh = Math.round((areaBottom - top) / k);
    dg.drawImage(frame, 0, top, vw, areaBottom - top, 0, 0, DW, dh);
    const px = dg.getImageData(0, 0, DW, dh).data;
    const blocks = findBlocks(px, DW, dh);
    if (detections <= 12) {
      seen.bubbles += blocks.filter((b) => b.kind === 'bubble').length;
      seen.media += blocks.filter((b) => b.kind === 'media').length;
      // mostly "pictures": a busy background (wallpaper) rather than plain bubbles
      if (detections === 12 && seen.media > Math.max(4, seen.bubbles * 1.5)) throw new NotAChat();
    }
    const viewTop = top - off;
    const viewBottom = areaBottom - off;
    for (const b of blocks) {
      const X = b.x * k;
      const Y = top + b.y * k;
      const W = b.w * k;
      const H = b.h * k;
      const cutTop = b.y <= 2 || (b.y < dh * 0.05 && !last && detections > 1);
      const cutBottom = b.y + b.h >= dh - 2;
      const complete = !cutTop && !cutBottom;
      if (b.kind === 'label' && (b.y < dh * 0.1 || !complete)) continue; // (the floating day at the top)
      const absY = Y - off;
      const tol = vh * 0.02;
      const hit = items.find(
        (it) =>
          it.seg === seg &&
          it.kind === b.kind &&
          Math.abs(it.x - X) < vw * 0.04 &&
          Math.abs(it.w - W) < vw * 0.04 &&
          (complete && it.complete ? Math.abs(it.y - absY) < tol && Math.abs(it.h - H) < tol : absY < it.y + it.h + tol && absY + H > it.y - tol),
      );
      const it: Item =
        hit ??
        (() => {
          const n: Item = {
            kind: b.kind,
            seg,
            y: absY,
            x: X,
            w: W,
            h: H,
            side: sideOfBlock(b, DW),
            motion: Infinity,
            complete,
            lastSeen: detections,
            fill: b.fill,
          };
          items.push(n);
          return n;
        })();
      it.lastSeen = detections;
      if (it.sent) continue;
      if (b.kind === 'media') {
        if (complete || absY < it.y) it.y = Math.min(it.y, absY);
        it.complete ||= complete;
        continue;
      }
      if (complete) {
        if (!it.complete || motion < it.motion) {
          it.complete = true;
          it.parts = undefined;
          it.y = absY;
          it.h = H;
          it.motion = motion;
          it.crop = cropOf(frame, X, Y, W, H);
        }
      } else if (b.kind === 'bubble' && !it.complete && b.h > dh * 0.5) {
        // taller than the screen: keep its parts as it scrolls past
        it.parts ??= [];
        const near = it.parts.some((p) => Math.abs(p.y - absY) < H * 0.3);
        if (!near)
          it.parts.push({
            y: absY,
            crop: cropOf(frame, X, Y, W, H),
            cutTop,
            cutBottom,
          });
        it.y = Math.min(it.y, absY);
        it.h = Math.max(it.y + it.h, absY + H) - it.y;
      }
    }
    // off screen now: read it
    for (const it of items) {
      if (it.sent || it.seg !== seg) continue;
      const gone = it.y + it.h < viewTop || it.y > viewBottom;
      if (gone || it.lastSeen < detections - 1) {
        if (it.kind === 'bubble' && !it.complete && !it.parts?.length) continue;
        send(it);
      }
    }
  };

  let how: string;
  try {
    how = await eachFrame(
      blob,
      from,
      async (frame, fw, fh, t) => {
        if (fw !== vw || fh !== vh) return; // (a frame of another size: skip)
        tm.frames++;
        const f0 = performance.now();
        sg.drawImage(frame, 0, 0, TW, th);
        const d = sg.getImageData(0, sTop, TW, sh).data;
        const g = new Uint8Array(TW * sh);
        for (let i = 0; i < g.length; i++) g[i] = (d[i * 4] * 3 + d[i * 4 + 1] * 6 + d[i * 4 + 2]) / 10;
        let motion = 0;
        if (prev) {
          const s = shiftOf(prev, g, TW, sh, guess);
          if (s.err > 22) {
            jumps.push([+t.toFixed(2), s.dy, +s.err.toFixed(1)]);
            // a jump too big to follow: carry on as a new piece
            seg++;
            off = 0;
            guess = 0;
            moved = Infinity;
          } else {
            guess = s.dy;
            off += (s.dy * vh) / th;
            total += s.dy;
            motion = Math.abs(s.dy);
            moved += motion;
          }
        }
        prev = g;
        tm.track += performance.now() - f0;
        still = motion === 0 ? still + 1 : 0;
        const last = t >= dur - 0.06;
        if (moved >= sh * 0.4 || (still === 2 && moved > 0) || last) {
          moved = 0;
          detect(frame, motion, last);
        }
        const w0 = performance.now();
        while (flying.size > workers * 6) await Promise.race(flying);
        tm.wait += performance.now() - w0;
        onProgress?.({
          stage: 'reading',
          done: 0.05 + 0.9 * Math.min(1, t / Math.max(dur, 0.01)),
          label: `Reading… (${Math.round((100 * t) / Math.max(dur, 0.01))}%)`,
        });
        if (onSave && t - lastSave > 3) {
          lastSave = t;
          const done = items.filter((it) => it.kind === 'media' || it.text !== undefined);
          onSave({
            t: Math.max(0, t - 2),
            messages: assemble(done, total, today),
          });
        }
      },
      signal,
    );
  } catch (e) {
    if (e instanceof NotAChat) return null;
    throw e;
  }
  (globalThis as { __chatStats?: object }).__chatStats = {
    how,
    detections,
    items: items.length,
    segs: seg + 1,
    seen,
    chrome,
    total,
    jumps: jumps.slice(0, 20),
    tm,
    workers,
    fills: (() => {
      const m: Record<string, number> = {};
      for (const it of items) if (it.kind === 'bubble' && it.fill) m[it.fill.join(',')] = (m[it.fill.join(',')] ?? 0) + 1;
      return m;
    })(),
  };
  if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
  onProgress?.({ stage: 'reading', done: 0.96, label: 'Finishing up…' });
  for (const it of items) send(it);
  while (flying.size) await Promise.race(flying);
  const bubbles = items.filter((it) => it.kind === 'bubble' && it.text).length;
  if (bubbles < 3 && from === 0) return null;
  const messages = assemble(items, total, today);
  // mostly "pictures": a busy background (wallpaper), not plain bubbles
  if (from === 0 && messages.filter((m) => m.kind === 'media').length > messages.filter((m) => !m.kind).length) return null;
  return {
    kind: 'conversation',
    messages,
    title,
  };
}

function cropOf(src: CanvasImageSource, x: number, y: number, w: number, h: number) {
  const c = canvas(w, h);
  c.getContext('2d', { willReadFrequently: true })!.drawImage(src, Math.round(x), Math.round(y), c.width, c.height, 0, 0, c.width, c.height);
  return c;
}

// ---- screenshots ----------------------------------------------------------------

/** Reads a chat screenshot. Null when it doesn't look like one. */
export async function readChatImage(blob: Blob, today: Date, onProgress?: (p: Progress) => void): Promise<Transcript | null> {
  onProgress?.({
    stage: 'loading',
    done: 0,
    label: 'Getting the text reader ready…',
  });
  await readersReady((x) =>
    onProgress?.({
      stage: 'loading',
      done: x * 0.3,
      label: 'Getting the text reader ready…',
    }),
  );
  const bmp = await createImageBitmap(blob);
  const vw = bmp.width;
  const vh = bmp.height;
  const full = canvas(vw, vh);
  full.getContext('2d')!.drawImage(bmp, 0, 0);
  bmp.close();
  onProgress?.({ stage: 'reading', done: 0.3, label: 'Reading the text…' });
  const top = Math.round(vh * 0.09);
  const bottom = Math.round(vh * 0.95);
  const DW = Math.min(540, vw);
  const k = vw / DW;
  const dh = Math.round((bottom - top) / k);
  const det = canvas(DW, dh);
  const dg = det.getContext('2d', { willReadFrequently: true })!;
  dg.drawImage(full, 0, top, vw, bottom - top, 0, 0, DW, dh);
  const blocks = findBlocks(dg.getImageData(0, 0, DW, dh).data, DW, dh)
    // the typing box at the bottom
    .filter((b) => !(b.kind === 'bubble' && b.y + b.h > dh * 0.86 && b.w > DW * 0.6));
  if (blocks.filter((b) => b.kind === 'bubble').length < 2) return null;
  const items: Item[] = blocks.map((b) => ({
    kind: b.kind,
    seg: 0,
    y: top + b.y * k,
    x: b.x * k,
    w: b.w * k,
    h: b.h * k,
    side: sideOfBlock(b, DW),
    motion: 0,
    complete: true,
    lastSeen: 0,
    fill: b.fill,
    crop: b.kind === 'media' ? undefined : cropOf(full, b.x * k, top + b.y * k, b.w * k, b.h * k),
  }));
  const title = await titleOf(cropOf(full, 0, Math.round(vh * 0.035), Math.round(vw * 0.8), top - Math.round(vh * 0.035)));
  await Promise.all(items.map((it) => readItem(it).catch(() => {})));
  return { kind: 'conversation', messages: assemble(items, 1, today), title };
}
