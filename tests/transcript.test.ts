import { describe, expect, it } from 'vitest';
import { classify, isClutter, layoutLines, mergeFrame, similarity, tidy, type ReadLine } from '../src/lib/transcript/layout';

const W = 1000;
const H = 2000;
const line = (text: string, x0: number, y0: number, x1: number, h = 40, confidence = 90): ReadLine => ({ text, x0, y0, x1, y1: y0 + h, confidence });

describe('transcript layout', () => {
  it('puts the other person on the left and you on the right, joining lines of one bubble', () => {
    const msgs = layoutLines(
      [
        line('9:41', 40, 20, 120), // status bar
        line('Sam', 470, 150, 530), // the contact's name
        line('Today 3:02 PM', 380, 200, 620), // date stamp in the middle
        line('hey are you coming', 60, 300, 520),
        line('tonight?', 60, 345, 230),
        line('yes! leaving at 7, | hope', 560, 460, 950),
        line('that works', 560, 505, 780), // short last line, mid-screen
        line('Delivered', 820, 555, 950, 30),
        line('ok see you there', 60, 620, 450),
      ],
      W,
      H,
    );
    expect(classify(msgs.map(({ side, text }) => ({ side, text })))).toEqual({
      kind: 'conversation',
      title: 'Sam',
      messages: [
        { side: 'left', text: 'hey are you coming tonight?' },
        { side: 'right', text: 'yes! leaving at 7, I hope that works' },
        { side: 'left', text: 'ok see you there' },
      ],
    });
  });

  it('treats a page of text as plain text, in reading order', () => {
    const msgs = layoutLines(
      [line('Shopping list', 100, 300, 900), line('eggs, milk and two loaves', 100, 345, 900), line('Call the plumber', 100, 600, 900)],
      W,
      H,
    );
    const t = classify(msgs);
    expect(t.kind).toBe('text');
    expect(t.messages.map((m) => m.text)).toEqual(['Shopping list eggs, milk and two loaves', 'Call the plumber']);
  });

  it('knows the phone clutter', () => {
    for (const s of ['Delivered', 'Delivere ed', 'Read 3:15 PM', 'iMessage', 'Text Message', 'Yesterday', '10:42 PM', '87%', '•••']) expect(isClutter(s), s).toBe(true);
    for (const s of ['Read the book yet?', 'see you at 7:30', 'ok']) expect(isClutter(s), s).toBe(false);
  });
});

describe('tidying misreads', () => {
  it('fixes I read as |, and marks from bubble edges', () => {
    expect(tidy('“Yes! | can leave Friday')).toBe('Yes! I can leave Friday');
    expect(tidy('i Got it. See you around 7 )')).toBe('Got it. See you around 7');
    expect(tidy('| think so')).toBe('I think so');
    expect(tidy('| after work')).toBe('after work');
    expect(tidy('a|b stays')).toBe('a|b stays');
  });
});

describe('screen recordings', () => {
  it('matches the same message read slightly differently in two frames', () => {
    expect(similarity('Are you coming tonight?', 'Are you corning tonight?')).toBeGreaterThan(0.8);
    expect(similarity('see you there', 'what time?')).toBeLessThan(0.5);
  });

  it('scrolling down: new messages are added once, in order', () => {
    const f1 = [{ side: 'left' as const, text: 'one' + ' message here' }, { side: 'right' as const, text: 'two is mine' }, { side: 'left' as const, text: 'three from them' }];
    const f2 = [{ side: 'right' as const, text: 'two is rnine' }, { side: 'left' as const, text: 'three from them' }, { side: 'right' as const, text: 'four is mine too' }];
    const f3 = [{ side: 'left' as const, text: 'three from them' }, { side: 'right' as const, text: 'four is mine too' }, { side: 'left' as const, text: 'five, the last one' }];
    let all = mergeFrame([], f1);
    all = mergeFrame(all, f2);
    all = mergeFrame(all, f3);
    expect(all.map((m) => m.text)).toEqual(['one message here', 'two is mine', 'three from them', 'four is mine too', 'five, the last one']);
  });

  it('scrolling up: older messages go before the ones already read', () => {
    let all = mergeFrame([], [{ side: 'left', text: 'three from them' }, { side: 'right', text: 'four is mine' }]);
    all = mergeFrame(all, [{ side: 'left', text: 'one message here' }, { side: 'right', text: 'two is mine' }, { side: 'left', text: 'three from them' }]);
    expect(all.map((m) => m.text)).toEqual(['one message here', 'two is mine', 'three from them', 'four is mine']);
  });

  it('a bubble cut off at the screen edge is replaced by its full reading', () => {
    let all = mergeFrame([], [{ side: 'right', text: 'are we still on for' }]);
    all = mergeFrame(all, [{ side: 'right', text: 'are we still on for dinner on friday?' }]);
    expect(all).toEqual([{ side: 'right', text: 'are we still on for dinner on friday?' }]);
  });
});
