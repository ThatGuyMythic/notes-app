import { describe, expect, it } from 'vitest';
import { chromeOf, dayOf, daysOfLabels, dayText, findBlocks, isBareTime, isJustLink, shiftOf, sideOfBlock, timeOf } from '../src/lib/transcript/bubbles';
import { cleanMessage, isLink, isVideo, isVoice, joinPieces } from '../src/lib/transcript/chat';
import { dateMark, isDateMark, transcriptText } from '../src/lib/transcript/text';

// a Friday
const TODAY = new Date(2026, 11, 11, 20, 0);
const ymd = (d: Date | null) => (d ? `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}` : null);

/** A picture to test with: black, with filled boxes (r,g,b) and loose "letters". */
function picture(w: number, h: number, boxes: [number, number, number, number, number][], dots: [number, number, number, number][] = []) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) px[i * 4 + 3] = 255;
  const put = (x: number, y: number, v: number) => {
    const o = (y * w + x) * 4;
    px[o] = px[o + 1] = px[o + 2] = v;
  };
  for (const [x, y, bw, bh, v] of boxes) {
    for (let yy = y; yy < y + bh; yy++) for (let xx = x; xx < x + bw; xx++) put(xx, yy, v);
    // white writing inside
    for (let yy = y + 8; yy < y + bh - 8; yy += 6) for (let xx = x + 10; xx < x + bw - 10; xx += 4) put(xx, yy, 250);
  }
  for (const [x, y, dw, dh] of dots) for (let yy = y; yy < y + dh; yy++) for (let xx = x; xx < x + dw; xx++) put(xx, yy, 200);
  return px;
}

describe('chat screens', () => {
  it('finds bubbles, their sides, and a date label between them', () => {
    const w = 540;
    const h = 600;
    const letters: [number, number, number, number][] = [];
    for (let i = 0; i < 14; i++) letters.push([200 + i * 10, 250, 6, 12]); // "Friday, Dec 4"
    const px = picture(w, h, [
      [12, 40, 300, 80, 45], // theirs
      [228, 140, 300, 60, 75], // mine
      [12, 300, 200, 60, 45],
    ], letters);
    const blocks = findBlocks(px, w, h);
    const bubbles = blocks.filter((b) => b.kind === 'bubble');
    expect(bubbles).toHaveLength(3);
    expect(bubbles.map((b) => sideOfBlock(b, w))).toEqual(['left', 'right', 'left']);
    const labels = blocks.filter((b) => b.kind === 'label');
    expect(labels).toHaveLength(1);
    expect(labels[0].y).toBeGreaterThan(200);
    expect(labels[0].y).toBeLessThan(300);
  });

  it('finds the background at the edges even when a bubble fills most of the screen', () => {
    const w = 540;
    const h = 600;
    const px = picture(w, h, [[12, 0, 500, 600, 45]]);
    const blocks = findBlocks(px, w, h);
    expect(blocks.filter((b) => b.kind === 'bubble')).toHaveLength(1);
    expect(blocks.filter((b) => b.kind === 'label')).toHaveLength(0);
  });

  it('tells how far the screen scrolled between two frames', () => {
    const w = 60;
    const h = 200;
    const a = new Uint8Array(w * h);
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) % 256;
    for (let i = 0; i < w * h; i++) a[i] = rnd();
    const down = 23;
    const b = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) b[y * w + x] = y - down >= 0 ? a[(y - down) * w + x] : 0;
    expect(shiftOf(a, b, w, h, 0).dy).toBe(down);
    expect(shiftOf(a, b, w, h, 20).dy).toBe(down);
  });

  it('finds the app bars (they stay put) and a floating button', () => {
    const w = 200;
    const h = 100;
    let seed = 3;
    const rnd = () => (seed = (seed * 16807) % 2147483647) % 256;
    const frames = [0, 1, 2, 3, 4, 5, 6, 7].map(() => {
      const g = new Uint8Array(w * h);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const i = y * w + x;
          if (y < 10 || y >= 90) g[i] = 80; // top bar, typing box
          else g[i] = rnd(); // the chat, moving
        }
      for (let y = 80; y < 86; y++) for (let x = 90; x < 110; x++) g[y * w + x] = 150; // the button
      return g;
    });
    const c = chromeOf(frames, w, h);
    expect(c.moved).toBe(true);
    expect(c.top).toBeCloseTo(0.1, 2);
    expect(c.bottom).toBeCloseTo(0.9, 2);
    expect(c.low).toBeCloseTo(0.8, 2);
  });
});

describe('dates', () => {
  it('reads the labels chat apps use', () => {
    expect(ymd(dayOf('Friday, Dec 4 · 6:01 PM', TODAY))).toBe('2026-12-4');
    expect(ymd(dayOf('Wednesday, Dec2+ 9:46 AM', TODAY))).toBe('2026-12-2');
    expect(ymd(dayOf('Mon, Nov 30 at 2:00 PM', TODAY))).toBe('2026-11-30');
    expect(ymd(dayOf('Yesterday • 3:10 PM', TODAY))).toBe('2026-12-10');
    expect(ymd(dayOf('Tuesday « 4:49 PM', TODAY))).toBe('2026-12-8');
    expect(ymd(dayOf('Friday', TODAY))).toBe('2026-12-4'); // last week's Friday
    expect(ymd(dayOf('Dec 20', TODAY))).toBe('2025-12-20'); // not in the future
    expect(ymd(dayOf('Dec 3, 2024', TODAY))).toBe('2024-12-3');
    expect(dayOf('where we', TODAY)).toBeNull();
    expect(timeOf('Monday + 11:37 PM')).toBe(23 * 60 + 37);
    expect(isBareTime('2:36 PM')).toBe(true);
    expect(isBareTime('Monday 2:36 PM')).toBe(false);
    expect(dayText(new Date(2026, 11, 4))).toBe('Friday, December 4, 2026');
  });

  it('gives bare times the day above them, or today when the time goes back', () => {
    const days = daysOfLabels(['Wednesday · 9:10 AM', '10:47 AM', '2:56 PM', 'Thursday · 8:00 AM', '6:01 PM', '9:56 AM', '12:07 PM'], TODAY);
    expect(days.map(ymd)).toEqual(['2026-12-9', '2026-12-9', '2026-12-9', '2026-12-10', '2026-12-10', '2026-12-11', '2026-12-11']);
    // the same day's label with its time cut off doesn't reset the time
    expect(daysOfLabels(['Wednesday · 9 AM', '5:42 PM', 'Wednesday « 5', '9:56 AM'], TODAY).map(ymd)).toEqual(['2026-12-9', '2026-12-9', '2026-12-9', '2026-12-11']);
    // a cut-off label ("Friday" of "Friday, Nov 20") can't mean last week when Nov 21 comes after it
    expect(daysOfLabels(['Nov 12 · 9 AM', 'Friday · 6:01', 'Nov 21 · 3 PM'], TODAY).map(ymd)).toEqual(['2026-11-12', null, '2026-11-21']);
    // a misread day that goes backwards is ignored
    expect(daysOfLabels(['Tuesday · 9 AM', 'Dec 3, 2024', 'Wednesday'], TODAY).map(ymd)).toEqual(['2026-12-8', null, '2026-12-9']);
  });
});

describe('messages', () => {
  it('knows a web address from a message with one in it', () => {
    expect(isJustLink('https://www.instagram.com/reel/DgX6Gvx')).toBe(true);
    expect(isJustLink('kittnotes.app is the new url now')).toBe(false);
  });

  it('tidies marks left by emoji and common misreadings', () => {
    expect(cleanMessage('Yeah ©')).toBe('Yeah');
    expect(cleanMessage('lol it’s aight. You were drunk -&-')).toBe('lol it’s aight. You were drunk');
    expect(cleanMessage('« no way')).toBe('« no way'.replace('« ', '« ')); // a quote mark we don't know stays
    expect(cleanMessage('Imao ya shes funny')).toBe('lmao ya shes funny');
    expect(cleanMessage('kk you chillin lol i hope you have fun!!! 2)')).toBe('kk you chillin lol i hope you have fun!!!');
    expect(cleanMessage('<3')).toBe('<3');
    expect(cleanMessage('ok <3')).toBe('ok <3');
  });

  it('knows links, voice messages and videos', () => {
    expect(isLink('.nstagram.com/reel /DfFtJsOKuUA/?fgnt =czh6dmJidXNtbDY1')).toBe(true);
    expect(isLink('https://www .Instagram.com/reel /DeFNKY7MT7EP/')).toBe(true);
    expect(isLink('Source: SoundCloud')).toBe(true);
    expect(isLink('@ wwwdtruity.com Cc OQ & ad : / Type in Depth')).toBe(true);
    expect(isLink('kittnotes.app is the new url now')).toBe(false);
    expect(isLink('i got 2 aces :(')).toBe(false);
    expect(isVoice('00:16')).toBe(true);
    expect(isVideo('] I 01:42')).toBe(true);
    expect(isVideo('see you at 7:30')).toBe(false);
    expect(cleanMessage('Will do 3) v')).toBe('Will do');
    expect(cleanMessage('So true J')).toBe('So true');
  });

  it('joins two stretches of a chat only where they meet', () => {
    const a = [
      { side: 'right' as const, text: 'hoppin on' },
      { side: 'left' as const, text: 'Gotta feed the monster too' },
      { side: 'right' as const, text: 'lol kk' },
    ];
    const b = [
      { side: 'left' as const, text: 'Gotta feed the monster too' },
      { side: 'right' as const, text: 'lol kk' },
      { side: 'right' as const, text: 'hoppin on' }, // a new message that happens to match an old one
    ];
    expect(joinPieces(a, b).map((m) => m.text)).toEqual(['hoppin on', 'Gotta feed the monster too', 'lol kk', 'lol kk', 'hoppin on']);
  });

  it('writes a transcript with each person’s name above their message and a line per day', () => {
    const text = transcriptText(
      [
        { side: 'center', kind: 'date', text: 'Friday, December 4, 2026' },
        { side: 'left', text: 'lol so accurate' },
        { side: 'right', kind: 'media', text: '(unreadable sent image)' },
        { side: 'right', text: 'kk all g' },
      ],
      { conversation: true, them: 'Olivia', me: 'Sky' },
    );
    expect(text).toBe('Friday, December 4, 2026\n\nOlivia\nlol so accurate\n\nSky\n(unreadable sent image)\n\nSky\nkk all g\n');
    expect(isDateMark(dateMark('Friday, December 4, 2026'))).toBe(true);
    expect(transcriptText([{ side: 'right', text: dateMark('Friday, December 4, 2026') }], { conversation: true, them: 'A', me: 'B' })).toBe('Friday, December 4, 2026\n');
  });
});
