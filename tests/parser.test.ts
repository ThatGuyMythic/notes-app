import { describe, expect, it } from 'vitest';
import { parseMessage, unwrap } from '../src/shared/parser';

const home = (s: string) => parseMessage(s, 'home');
const inline = (s: string) => parseMessage(s, 'inline');
const none = { text: null, list: null };

describe('parser: home chat / texting number', () => {
  it('empty', () => expect(home('  \n ')).toEqual({ kind: 'empty' }));

  it('#name makes a top-level folder', () => {
    expect(home('#ideas')).toEqual({ kind: 'createFolder', parent: null, name: 'ideas', content: none });
    expect(home('# big ideas ')).toMatchObject({ kind: 'createFolder', name: 'big ideas' });
  });

  it('parent #name makes a nested folder, with content', () => {
    expect(home('work stuff #q1 plans\nfirst line\nsecond')).toEqual({
      kind: 'createFolder', parent: 'work stuff', name: 'q1 plans', content: { text: 'first line\nsecond', list: null },
    });
  });

  it('*title and folder *title', () => {
    expect(home('*shopping')).toMatchObject({ kind: 'createNote', folder: null, title: 'shopping' });
    expect(home('home *shopping list')).toMatchObject({ kind: 'createNote', folder: 'home', title: 'shopping list' });
  });

  it('~title and folder ~title', () => {
    expect(home('~plan')).toMatchObject({ kind: 'newVersion', folder: null, title: 'plan' });
    expect(home('work ~plan')).toMatchObject({ kind: 'newVersion', folder: 'work', title: 'plan' });
  });

  it('bracket syntax for the texting number', () => {
    expect(home('#[big ideas]')).toMatchObject({ kind: 'createFolder', name: 'big ideas' });
    expect(home('[work stuff] *[q1 plan]')).toMatchObject({ kind: 'createNote', folder: 'work stuff', title: 'q1 plan' });
    expect(unwrap(' [a b] ')).toBe('a b');
  });

  it('plain line 1 is a target, the rest is content', () => {
    expect(home('ideas\nhello')).toMatchObject({ kind: 'target', name: 'ideas', content: { text: 'hello', list: null } });
    expect(home('ideas')).toMatchObject({ kind: 'target', name: 'ideas', content: none });
    // the whole message is kept for when line 1 matches nothing
    expect(home('ideas\nhello')).toMatchObject({ whole: { text: 'ideas\nhello', list: null } });
  });

  it('checklists need a list name', () => {
    expect(home('groceries\nweekly\n- milk\n-eggs\n- ')).toMatchObject({
      kind: 'target', name: 'groceries', content: { text: null, list: { name: 'weekly', items: ['milk', 'eggs'] } },
    });
    // as a whole message, line 1 is the list name
    expect(home('groceries\n- milk')).toMatchObject({ kind: 'target', error: expect.any(String), whole: { list: { name: 'groceries', items: ['milk'] } } });
    // text mixed with "- " lines is one text bubble, not a broken checklist
    expect(home('groceries\nhello\nweekly\n- milk')).toMatchObject({ content: { text: 'hello\nweekly\n- milk', list: null } });
  });

  it('undo, pin, unpin', () => {
    expect(home('undo')).toEqual({ kind: 'undo' });
    expect(home('UNDO')).toEqual({ kind: 'undo' });
    expect(home('undo\nmore')).toMatchObject({ kind: 'error' });
    expect(home('pin taxes 2026')).toEqual({ kind: 'pin', term: 'taxes 2026' });
    expect(home('unpin taxes')).toEqual({ kind: 'unpin', term: 'taxes' });
  });

  it('missing names are errors', () => {
    expect(home('#')).toMatchObject({ kind: 'error' });
    expect(home('*  ')).toMatchObject({ kind: 'error' });
    expect(home('work #')).toMatchObject({ kind: 'error' });
  });

  it('+ is only for open notes', () => expect(home('+more')).toMatchObject({ kind: 'error' }));

  it('leading blank lines are skipped and CRLF is fine', () => {
    expect(home('\r\n\r\n#a\r\nb')).toMatchObject({ kind: 'createFolder', name: 'a', content: { text: 'b' } });
  });
});

describe('parser: inside a folder or note', () => {
  it('plain text is content', () => {
    expect(inline('hello there\nsecond line')).toEqual({ kind: 'content', content: { text: 'hello there\nsecond line', list: null } });
  });

  it('symbols at the start still create', () => {
    expect(inline('*todo\nfirst')).toMatchObject({ kind: 'createNote', folder: null, title: 'todo', content: { text: 'first' } });
    expect(inline('#sub')).toMatchObject({ kind: 'createFolder', parent: null, name: 'sub' });
  });

  it('"X *Y" is content, with the command reading kept for the resolver', () => {
    const p = inline('I love *stars');
    expect(p).toMatchObject({ kind: 'content', content: { text: 'I love *stars' } });
    expect(p).toMatchObject({ ifFolder: { folder: 'I love', command: 'createNote', name: 'stars' } });
  });

  it('a checklist with its name', () => {
    expect(inline('Shopping\n- eggs\n- milk')).toEqual({ kind: 'content', content: { text: null, list: { name: 'Shopping', items: ['eggs', 'milk'] } } });
  });

  it('+text merges', () => {
    expect(inline('+ and one more thing')).toEqual({ kind: 'merge', content: { text: 'and one more thing', list: null } });
    expect(inline('+')).toMatchObject({ kind: 'error' });
    // "- item" lines need no list name when merging
    expect(inline('+- eggs\n- milk')).toEqual({ kind: 'merge', content: { text: '- eggs\n- milk', list: null } });
  });
});

describe('pasted documents', () => {
  const doc = '# Project: notes app\n\n## Overview\nA chat-style app.\n- one\n- two\n\n### Home\n@ mentions are fine\n* bullet';
  it('a pasted Markdown document is one text bubble, wherever it is pasted', () => {
    expect(inline(doc)).toMatchObject({ kind: 'content', content: { text: doc, list: null } });
    expect(home(doc)).toMatchObject({ kind: 'target', whole: { text: doc, list: null } });
  });
  it('in a long paste, "# " and "* " with a space are headings and bullets, not commands', () => {
    expect(inline('# Heading\na\nb\nc\nd\ne')).toMatchObject({ kind: 'content', content: { text: '# Heading\na\nb\nc\nd\ne' } });
    expect(home('# big ideas')).toMatchObject({ kind: 'createFolder', name: 'big ideas' });
    expect(inline('#ideas')).toMatchObject({ kind: 'createFolder', name: 'ideas' });
    expect(inline('*plan')).toMatchObject({ kind: 'createNote', title: 'plan' });
  });
  it('a real checklist and a lone bad date still behave as before', () => {
    expect(inline('Groceries\n- milk\n- eggs')).toMatchObject({ content: { list: { name: 'Groceries', items: ['milk', 'eggs'] } } });
    expect(inline('@banana')).toMatchObject({ kind: 'error' });
    expect(inline('dentist\n@12/25')).toMatchObject({ content: { text: 'dentist', dates: [expect.anything()] } });
  });
});
