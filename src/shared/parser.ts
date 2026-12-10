// The one message parser. Used by the in-app chat (offline, in the browser)
// and, in the last stage, by the texting-number service, so both behave the same.
// It is pure: it only reads the text. Looking names up is the resolver's job.
import { type DateSpec, parseDateLine } from './dates';

export type ParseMode =
  /** Home chat / texting number: line 1 is always a name or command. */
  | 'home'
  /** Inside a folder or an open note: plain text is content for that note. */
  | 'inline';

export interface Content {
  /** Plain text for a text bubble, or null. */
  text: string | null;
  /** Checklist lines: a list name followed by "- item" lines. */
  list: { name: string; items: string[] } | null;
  /** Photos/videos sent with the message (added by the app, not parsed). */
  media?: import('./types').MediaDraft[];
  /** "@..." lines: dates attached to the bubble (and so to its note version). */
  dates?: DateSpec[];
  /** Inline links picked in the composer (added by the app, not parsed). */
  links?: import('./links').LinkDraft[];
}

export type CommandKind = 'createFolder' | 'createNote' | 'newVersion';

export type Parsed =
  | { kind: 'empty' }
  | { kind: 'error'; message: string }
  | { kind: 'undo' }
  | { kind: 'pin' | 'unpin'; term: string }
  | { kind: 'merge'; content: Content }
  | { kind: 'createFolder'; parent: string | null; name: string; content: Content }
  | { kind: 'createNote'; folder: string | null; title: string; content: Content }
  | { kind: 'newVersion'; folder: string | null; title: string; content: Content }
  /** Home: a plain name to look up (folder, "folder title", or note title). */
  | {
      kind: 'target';
      name: string;
      /** Lines after line 1 (used when line 1 matches a folder or note). */
      content: Content;
      /** Error in those lines, if any. */
      error?: string;
      /** The whole message as content (used when line 1 matches nothing: it goes to main). */
      whole: Content | { error: string };
    }
  /**
   * Inline: content for the open note. If line 1 looked like "X *Y" / "X #Y" / "X ~Y",
   * `ifFolder` holds that reading; the resolver uses it only when X is an existing folder.
   */
  | { kind: 'content'; content: Content; error?: string; ifFolder?: { folder: string; command: CommandKind; name: string; content: Content } };

const SYMBOL: Record<string, CommandKind> = { '#': 'createFolder', '*': 'createNote', '~': 'newVersion' };

/** "[two words]" -> "two words" (bracket syntax for the texting number). */
export function unwrap(name: string): string {
  const t = name.trim();
  return t.startsWith('[') && t.endsWith(']') ? t.slice(1, -1).trim() : t;
}

const DASH = /^\s*-\s?(.*)$/;
const AT = /^\s*@(.*)$/;

/** Parses the content lines of a message (everything after line 1, or all of it inline). */
export function parseContent(all: string[]): Content | { error: string } {
  // "@..." lines are dates; any words after the date stay as text
  const dates: DateSpec[] = [];
  const lines: string[] = [];
  // in a long message (pasted text, say) an "@..." line that isn't a date is just text;
  // in a short typed one it's probably a typo in a date, so say so
  const prose = all.filter((l) => l.trim() !== '').length >= 6;
  for (const l of all) {
    const at = AT.exec(l);
    if (!at) {
      lines.push(l);
      continue;
    }
    const r = parseDateLine(at[1]);
    if ('error' in r) {
      if (prose) {
        lines.push(l);
        continue;
      }
      return r;
    }
    dates.push(r.spec);
    if (r.rest) lines.push(r.rest);
  }
  const c = parseLines(lines);
  if ('error' in c || dates.length === 0) return c;
  return { ...c, dates };
}

function parseLines(lines: string[]): Content | { error: string } {
  // drop blank lines at both ends
  let a = 0;
  let b = lines.length;
  while (a < b && lines[a].trim() === '') a++;
  while (b > a && lines[b - 1].trim() === '') b--;
  const body = lines.slice(a, b);
  if (body.length === 0) return { text: null, list: null };

  const firstDash = body.findIndex((l) => DASH.test(l));
  if (firstDash === -1) return { text: body.join('\n'), list: null };

  const others = body.filter((l) => !DASH.test(l) && l.trim() !== '');
  const nameLines = body.slice(0, firstDash).filter((l) => l.trim() !== '');
  // "- " lines mixed with other text (a pasted document, notes with bullets) stay as one text bubble;
  // only "list name" + "- item" lines make a checklist
  if (others.length !== nameLines.length || nameLines.length > 1) return { text: body.join('\n'), list: null };
  if (nameLines.length === 0) {
    return { error: 'A checklist needs a list name on the line before the first "- item".' };
  }
  const items = body
    .filter((l) => DASH.test(l))
    .map((l) => (DASH.exec(l)?.[1] ?? '').trim())
    .filter((t) => t !== '');
  if (items.length === 0) return { error: 'Add at least one "- item" to the list.' };
  return { text: null, list: { name: nameLines[0].trim(), items } };
}

function splitCommand(line: string, long = false): { command: CommandKind; before: string | null; name: string } | null {
  const first = line[0];
  // in a long pasted document, "# Heading" / "* bullet" (a symbol then a space) is Markdown, not a command
  if (long && first in SYMBOL && /^\S\s+\S/.test(line)) return null;
  if (first in SYMBOL) return { command: SYMBOL[first], before: null, name: unwrap(line.slice(1)) };
  // "X #Y", "X *Y", "X ~Y": the earliest " #", " *" or " ~" splits (names can't contain them)
  let best = -1;
  for (const s of [' #', ' *', ' ~']) {
    const i = line.indexOf(s);
    if (i > 0 && (best === -1 || i < best)) best = i;
  }
  if (best === -1) return null;
  return {
    command: SYMBOL[line[best + 1]],
    before: unwrap(line.slice(0, best)),
    name: unwrap(line.slice(best + 2)),
  };
}

const LABEL: Record<CommandKind, string> = {
  createFolder: 'folder name after #',
  createNote: 'note title after *',
  newVersion: 'note title after ~',
};

function build(command: CommandKind, before: string | null, name: string, content: Content): Parsed {
  if (command === 'createFolder') return { kind: 'createFolder', parent: before, name, content };
  if (command === 'createNote') return { kind: 'createNote', folder: before, title: name, content };
  return { kind: 'newVersion', folder: before, title: name, content };
}

export function parseMessage(raw: string, mode: ParseMode): Parsed {
  const text = raw.replace(/\r\n?/g, '\n');
  if (text.trim() === '') return { kind: 'empty' };
  const lines = text.split('\n');
  // first non-blank line is line 1
  while (lines.length && lines[0].trim() === '') lines.shift();
  const line1 = lines[0].trim();
  const rest = lines.slice(1);

  const contentOf = (ls: string[]): Content | Parsed => {
    const c = parseContent(ls);
    return 'error' in c ? { kind: 'error', message: c.error } : c;
  };
  const isParsed = (x: Content | Parsed): x is Parsed => 'kind' in x;

  if (/^undo$/i.test(line1)) {
    if (rest.some((l) => l.trim() !== '')) return { kind: 'error', message: 'Send "undo" on its own.' };
    return { kind: 'undo' };
  }
  const pin = /^(pin|unpin)\s+(.+)$/i.exec(line1);
  if (pin && rest.every((l) => l.trim() === '')) {
    return { kind: pin[1].toLowerCase() as 'pin' | 'unpin', term: pin[2].trim() };
  }

  if (line1.startsWith('+')) {
    if (mode === 'home') return { kind: 'error', message: 'Open a note first, then use + to merge into a bubble.' };
    // merged text is taken as typed: "- item" lines need no list name here,
    // the target bubble decides (a list gets items, a text bubble gets lines)
    const dates: DateSpec[] = [];
    const kept: string[] = [];
    for (const l of [line1.slice(1).replace(/^\s/, ''), ...rest]) {
      const at = AT.exec(l);
      if (!at) {
        kept.push(l);
        continue;
      }
      const r = parseDateLine(at[1]);
      if ('error' in r) return { kind: 'error', message: r.error };
      dates.push(r.spec);
      if (r.rest) kept.push(r.rest);
    }
    const text = kept.join('\n').replace(/^\s*\n|\s+$/g, '');
    if (!text.trim() && !dates.length) return { kind: 'error', message: 'Type something after + to merge.' };
    return { kind: 'merge', content: { text: text.trim() ? text : null, list: null, ...(dates.length ? { dates } : {}) } };
  }

  const long = lines.filter((l) => l.trim() !== '').length >= 6;
  const cmd = splitCommand(line1, long);

  if (mode === 'home') {
    if (cmd) {
      const c = contentOf(rest);
      if (isParsed(c)) return c;
      if (!cmd.name) return { kind: 'error', message: `Type a ${LABEL[cmd.command]}.` };
      if (cmd.before === '') return { kind: 'error', message: 'Type a folder name before the symbol.' };
      return build(cmd.command, cmd.before, cmd.name, c);
    }
    const c = parseContent(rest);
    return {
      kind: 'target',
      name: unwrap(line1),
      content: 'error' in c ? { text: null, list: null } : c,
      error: 'error' in c ? c.error : undefined,
      whole: parseContent(lines),
    };
  }

  // inline
  if (cmd && cmd.before === null) {
    const c = contentOf(rest);
    if (isParsed(c)) return c;
    // inside a note, "~" on its own starts a new version of that note
    if (!cmd.name && cmd.command === 'newVersion') return build('newVersion', null, '', c);
    if (!cmd.name) return { kind: 'error', message: `Type a ${LABEL[cmd.command]}.` };
    return build(cmd.command, null, cmd.name, c);
  }
  const all = parseContent(lines);
  let ifFolder: Extract<Parsed, { kind: 'content' }>['ifFolder'];
  if (cmd && cmd.before && cmd.name) {
    const c = contentOf(rest);
    if (!isParsed(c)) ifFolder = { folder: cmd.before, command: cmd.command, name: cmd.name, content: c };
  }
  if ('error' in all) {
    // still might be a valid "X *Y" command; the resolver decides
    if (!ifFolder) return { kind: 'error', message: all.error };
    return { kind: 'content', content: { text: null, list: null }, error: all.error, ifFolder };
  }
  return { kind: 'content', content: all, ifFolder };
}
