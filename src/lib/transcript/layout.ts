// Turns the lines a text reader found in a picture into messages: who said what (left or
// right, like the conversation on screen), in order, without the phone's own clutter.
// Pure functions, so they're tested without any pictures (tests/transcript.test.ts).

export interface ReadLine {
  text: string;
  /** 0–100, as the reader reports it */
  confidence: number;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** how busy the picture is around the line (0 = plain colour, as in a bubble) */
  busy?: number;
  /** the size of the writing (the reader's row height; steadier than the box's height) */
  size?: number;
  /** the left and right edges of the bubble around the line, when one was found */
  bx0?: number;
  bx1?: number;
}

export type MsgSide = 'left' | 'right' | 'center';

export interface TranscriptMsg {
  side: MsgSide;
  text: string;
  /** how far down the picture it was (0–1), for lines in the middle */
  at?: number;
  /** how sure the reader was (on average over its lines), 0–100 */
  confidence?: number;
  /** every reading of this message so far (a recording shows it in several frames) */
  readings?: { text: string; confidence: number }[];
  /** a day line between messages, or a picture/link that can't be read */
  kind?: 'date' | 'media';
}

export interface Transcript {
  /** a conversation (messages on both sides) or just text (a page, a sign, a note) */
  kind: 'conversation' | 'text';
  messages: TranscriptMsg[];
  /** a conversation's name from the top of the screen (the other person's name), if it showed */
  title?: string;
}

// the phone's own words that aren't part of anyone's message
const CLUTTER = [
  /^(delivered|read|seen|sent|sending…?|sending\.\.\.|not delivered|edited|typing…?)$/i,
  /^read\s+(\d{1,2}:\d{2}\s*(am|pm)?|yesterday|today)$/i,
  /^(imessage|text message|sms|mms|rcs( message)?|chat|message|messages|type a message|write a message)$/i,
  /^(today|yesterday|now|just now)$/i,
  /^(today|yesterday|mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+\d{1,2}:\d{2}\s*(am|pm)?$/i,
  /^\d{1,2}:\d{2}\s*(am|pm)?$/i,
  /^(lte|5g|4g|wi-?fi|\d{1,3}%)$/i,
];

const hasWords = (s: string) => /[\p{L}\p{N}]/u.test(s);

const I_NEXT = /^(am|was|will|would|can|can't|cant|could|should|have|had|got|get|need|want|love|like|liked|know|knew|don't|dont|didn't|didnt|guess|just|mean|meant|see|saw|hope|feel|felt|did|do|said|say|told|went|go|think|thought|really|also|wish|bet|miss|might|must|tried|try|made|make|keep|kept|forgot|remember|agree|swear|promise|literally|already|still|never|always|only|totally|actually|haven't|havent|wasn't|wasnt|won't|wont|'m|'ll|'d|'ve|’m|’ll)$/;

/** Common misreads: a lone | is the word I; stray marks from a bubble's edge at either end. */
export function tidy(text: string) {
  return text
    .replace(/\s+/g, ' ')
    // a line starting with | is the word I ("| think so"), unless the next word can't follow I:
    // then it's a bubble's left rim ("| after work")
    .replace(/^\|\s+(?=([a-z']+))/, (_m, next: string) => (I_NEXT.test(next) ? 'I ' : ''))
    .replace(/\s+\|$/, '')
    .replace(/(^|\s)\|(?=\s|$|['’])/g, '$1I')
    .replace(/^[“”"'‘’()[\]{}|]+\s*/, '')
    .replace(/^[il|]\s+(?=[A-Z])/, '')
    .replace(/\s+[)\]}|“”"]+$/, '')
    .replace(/^[“”"]+|[“”"]+$/g, '')
    .trim();
}

const CLUTTER_WORDS = ['delivered', 'imessage', 'textmessage', 'notdelivered', 'rcsmessage', 'rcsmess', 'chatmessage', 'typeamessage', 'message'];

export function isClutter(text: string) {
  const t = text.trim().replace(/\s+/g, ' ');
  if (!hasWords(t)) return true;
  if (CLUTTER.some((r) => r.test(t))) return true;
  // misread versions too ("Delivere ed")
  const n = t.toLowerCase().replace(/[^a-z]/g, '');
  return n.length >= 5 && CLUTTER_WORDS.some((w) => similarity(n, w) >= 0.7);
}

/** Which side a line sits on, from its gaps to the left and right edges. */
export function sideOf(l: ReadLine, width: number): MsgSide {
  const by = (x0: number, x1: number): MsgSide => {
    const leftGap = x0 / width;
    const rightGap = 1 - x1 / width;
    if (leftGap < rightGap * 0.6) return 'left';
    if (rightGap < leftGap * 0.6) return 'right';
    return 'center';
  };
  const side = by(l.x0, l.x1);
  // a short message (or one ending in an emoji the reader skipped) can look centred:
  // then the edges of its bubble decide, if a sensible bubble was found around it
  if (side === 'center' && l.bx0 !== undefined && l.bx1 !== undefined) {
    const bw = l.bx1 - l.bx0;
    const inside = l.bx0 <= l.x0 && l.bx1 >= l.x1;
    const realEdges = l.bx0 > width * 0.01 && l.bx1 < width * 0.99;
    if (inside && realEdges && bw < width * 0.85 && l.bx0 > l.x0 - width * 0.15 && l.bx1 < l.x1 + width * 0.25) return by(l.bx0, l.bx1);
  }
  return side;
}

/** Lines → messages for one picture. */
export function layoutLines(lines: ReadLine[], width: number, height: number, opts: { cutEdges?: boolean } = {}): TranscriptMsg[] {
  const kept = lines
    .map((l) => ({ ...l, text: tidy(l.text) }))
    .filter((l) => l.text && hasWords(l.text))
    // weak guesses that are only a character or two are usually smudges
    .filter((l) => !(l.confidence < 45 && l.text.replace(/\W/g, '').length < 3))
    // words that are part of a photo, a video or the chat's wallpaper (busy behind them),
    // unless the reader is sure of them
    .filter((l) => (l.busy ?? 0) <= 24 || l.confidence >= 88)
    // poor guesses are usually smudges, a bubble's edge or blur
    .filter((l) => l.confidence >= 50 || l.text.replace(/\W/g, '').length >= 8)
    // a lone mark (a bubble's rim read as | or a bracket) unless the reader is sure
    .filter((l) => l.text.replace(/[^\p{L}\p{N}]/gu, '').length >= 2 || l.confidence >= 90)
    // the status bar (time, signal, battery) at the very top
    .filter((l) => l.y1 / height > 0.055)
    // in a screen recording, a bubble cut off by the screen's edge is read whole in another frame
    .filter((l) => !opts.cutEdges || (l.y0 / height > 0.02 && l.y1 / height < 0.98))
    .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);

  const msgs: { side: MsgSide; text: string; y1: number; lineH: number; x0: number; x1: number; conf: number; n: number; boxH: number }[] = [];
  for (const l of kept) {
    if (isClutter(l.text)) continue;
    const h = Math.max(1, l.size ?? l.y1 - l.y0);
    const boxH = Math.max(1, l.y1 - l.y0);
    const last = msgs[msgs.length - 1];
    // a short last line of a bubble sits mid-screen: it belongs to the line above when it
    // starts where that one starts (bubble text is left-aligned)
    if (last && l.y0 - last.y1 < Math.max(last.boxH, boxH) * 0.95 && Math.abs(l.x0 - last.x0) < 0.04 * width && h / last.lineH > 0.8 && h / last.lineH < 1.25) {
      last.text += (/[-‐]$/.test(last.text) ? '' : ' ') + l.text;
      last.y1 = l.y1;
      last.x1 = Math.max(last.x1, l.x1);
      last.conf = (last.conf * last.n + l.confidence) / (last.n + 1);
      last.n++;
      continue;
    }
    const side = sideOf(l, width);
    // the next line of the same bubble: same side, close below, overlapping sideways
    if (
      last &&
      last.side === side &&
      // same size of writing (a small "Delivered" under a bubble isn't part of it)
      h / last.lineH > 0.8 && h / last.lineH < 1.25 &&
      l.y0 - last.y1 < Math.max(last.boxH, boxH) * 0.95 &&
      Math.min(last.x1, l.x1) - Math.max(last.x0, l.x0) > -0.05 * width
    ) {
      last.text += (/[-‐]$/.test(last.text) ? '' : ' ') + l.text;
      last.y1 = l.y1;
      last.x0 = Math.min(last.x0, l.x0);
      last.x1 = Math.max(last.x1, l.x1);
      last.conf = (last.conf * last.n + l.confidence) / (last.n + 1);
      last.n++;
      continue;
    }
    msgs.push({ side, text: l.text, y1: l.y1, lineH: h, x0: l.x0, x1: l.x1, conf: l.confidence, n: 1, boxH });
  }
  // small print under bubbles ("Delivered", times, "Edited") is smaller than the messages
  const heights = msgs.map((m) => m.lineH).sort((a, b) => a - b);
  const typical = heights[Math.floor(heights.length / 2)] ?? 0;
  return msgs
    // small print: "Delivered", times, quoted replies ("Sam: …" in a smaller box above a
    // message), link-preview details. Messages are written bigger than all of these.
    .filter((m) => !(m.side !== 'center' && m.lineH < typical * 0.75))
    // giant letters are part of a picture or the wallpaper, not a message
    .filter((m) => m.lineH < typical * 1.7)
    // a few letters the reader wasn't sure of: usually part of a picture or the wallpaper
    .filter((m) => !(m.text.replace(/[^\p{L}\p{N}]/gu, '').length <= 4 && m.conf < 75))
    // a whole message the reader was unsure of is mostly garbage
    .filter((m) => m.conf >= 55)
    .map(({ side, text, conf, y1 }) => ({ side, text: tidy(text), confidence: conf, ...(side === 'center' ? { at: y1 / height } : {}) }))
    // a lone letter or mark left over from an edge isn't a message
    .filter((m) => m.text.replace(/[^\p{L}\p{N}]/gu, '').length >= 2);
}

/** A conversation has messages on both sides; anything else is plain text, kept in order. */
export function classify(messages: TranscriptMsg[]): Transcript {
  const left = messages.filter((m) => m.side === 'left').length;
  const right = messages.filter((m) => m.side === 'right').length;
  if (left >= 1 && right >= 1 && left + right >= messages.length * 0.6) {
    // lines in the middle are the contact's name, dates and the like: the first short one names the chat
    const center = messages.filter((m) => m.side === 'center');
    const title = center.find((m) => (m.at ?? 0) < 0.2 && m.text.length <= 30 && /\p{L}/u.test(m.text))?.text;
    return { kind: 'conversation', messages: messages.filter((m) => m.side !== 'center'), title };
  }
  return { kind: 'text', messages: messages.map((m) => ({ side: 'right', text: m.text })) };
}

// ---- several frames of a screen recording ---------------------------------

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** 0–1: how alike two texts are, forgiving the small misreads that differ between frames. */
export function similarity(a: string, b: string) {
  const x = norm(a).slice(0, 120);
  const y = norm(b).slice(0, 120);
  if (!x.length && !y.length) return 1;
  if (!x.length || !y.length) return 0;
  if (x === y) return 1;
  // one is a cut-off part of the other (a bubble half off the screen)
  if ((x.length >= 8 && y.includes(x)) || (y.length >= 8 && x.includes(y))) return 0.9;
  let prev = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    const cur = [i];
    for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[y.length] / Math.max(x.length, y.length);
}

const SAME = 0.8;

/**
 * The best of several readings of one message: a bubble cut off at the screen's edge loses
 * to the whole one; otherwise the reading that most frames agree on, then the surest.
 */
export function bestReading(readings: { text: string; confidence: number }[]) {
  const longest = Math.max(...readings.map((r) => norm(r.text).length));
  // readings much shorter than the longest are cut off
  const whole = readings.filter((r) => norm(r.text).length >= longest - 3);
  const votes = new Map<string, { text: string; n: number; conf: number }>();
  for (const r of whole) {
    const k = norm(r.text);
    const v = votes.get(k) ?? { text: r.text, n: 0, conf: 0 };
    v.n++;
    if (r.confidence >= v.conf) {
      v.conf = r.confidence;
      v.text = r.text;
    }
    votes.set(k, v);
  }
  const best = [...votes.values()].sort((a, b) => b.n - a.n || b.conf - a.conf)[0];
  return { text: best.text, confidence: best.conf };
}

/**
 * Adds one frame's messages to what's been read so far. Messages already seen (in any
 * frame) are matched rather than repeated; new ones go in where they appear relative
 * to the ones around them, so scrolling either way keeps the order.
 */
export function mergeFrame(sofar: TranscriptMsg[], frame: TranscriptMsg[]): TranscriptMsg[] {
  const out = [...sofar];
  const match = frame.map((m) => {
    let best = -1;
    let score = SAME;
    out.forEach((o, i) => {
      if (o.side !== m.side) return;
      const s = similarity(o.text, m.text);
      if (s >= score) {
        best = i;
        score = s;
      }
    });
    return best;
  });
  let anchor = -1; // where the last message of this frame sits in `out`
  frame.forEach((m, k) => {
    if (match[k] >= 0) {
      const i = match[k];
      // keep every reading; the text shown is the one most readings agree on (see bestReading)
      const o = out[i];
      const readings = [...(o.readings ?? [{ text: o.text, confidence: o.confidence ?? 0 }]), ...(m.readings ?? [{ text: m.text, confidence: m.confidence ?? 0 }])];
      out[i] = { ...o, readings, ...bestReading(readings) };
      anchor = Math.max(anchor, i);
      return;
    }
    // new: after the previous message of this frame, or before the next one that's known
    let at: number;
    if (anchor >= 0) at = anchor + 1;
    else {
      const next = match.slice(k + 1).find((x) => x >= 0);
      at = next !== undefined ? next : out.length;
    }
    out.splice(at, 0, m);
    for (let j = k + 1; j < match.length; j++) if (match[j] >= at) match[j]++;
    anchor = at;
  });
  return out;
}
