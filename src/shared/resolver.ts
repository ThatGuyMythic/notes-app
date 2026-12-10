// Turns a parsed message into database changes plus the reply text.
// Works against a small Lookup interface so the same code can run in the
// browser (local database) and in the texting-number service (server).
import { folderNameProblem, noteTitleProblem } from './naming';
import { applyTokens, type LinkDraft, plainText, token } from './links';
import { type DateValue, describeDate, parseDateText, resolveDate } from './dates';
import { parseMessage, type Content, type Parsed } from './parser';
import type { Entry, EntryItem, Folder, MediaDraft, Note, NoteVersion, Op, Side } from './types';

export interface Lookup {
  /** All of the user's own folders. */
  folders(): Promise<Folder[]>;
  /** All notes in those folders, central notes included. */
  notes(): Promise<Note[]>;
  currentVersion(noteId: string): Promise<NoteVersion | undefined>;
  /** Every version of a note. */
  versions(noteId: string): Promise<NoteVersion[]>;
  entries(versionId: string): Promise<Entry[]>;
  items(entryId: string): Promise<EntryItem[]>;
}

export interface Env {
  userId: string;
  now(): string;
  newId(): string;
  /** Today's date on the device, YYYY-MM-DD (for dates without a year). */
  today?(): string;
}

/** A problem found while building the change; the whole message is refused. */
class PlanError extends Error {}

function localToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

interface Extras {
  /** Folders and notes the links create, before the bubble. */
  pre: Op[];
  text: string | null;
  dates: DateValue[];
  /** "created folder "x"" etc., for the reply */
  made: string[];
}

/** Turns picked links into tokens (creating new folders/notes) and works out the dates. */
async function prepExtras(env: Env, lookup: Lookup, content: Content): Promise<Extras> {
  const today = env.today?.() ?? localToday();
  const dates: DateValue[] = [];
  for (const spec of content.dates ?? []) {
    const v = resolveDate(spec, today);
    if ('error' in v) throw new PlanError(v.error);
    dates.push(v);
  }
  const out: Extras = { pre: [], text: content.text, dates, made: [] };
  const links = (content.links ?? []).filter((l) => content.text?.includes(l.literal));
  if (!links.length) return out;
  const folders = [...(await lookup.folders())];
  const notes = [...(await lookup.notes())];
  const newFolders = new Map<string, string>(); // lower name -> id
  const newNotes = new Map<string, string>(); // folderId|lower title -> id
  const folderFor = (name: string): string => {
    const have = folders.find((f) => eq(f.name, name));
    if (have) return have.id;
    const key = name.toLowerCase();
    if (newFolders.has(key)) return newFolders.get(key)!;
    const problem = folderNameProblem(name, folders, notes);
    if (problem) throw new PlanError(`${problem}.`);
    const made = newFolderOps(env, name, null);
    out.pre.push(...made.ops);
    newFolders.set(key, made.folderId);
    folders.push({ id: made.folderId, name, parent_folder_id: null } as Folder);
    notes.push({ id: made.centralId, folder_id: made.folderId, title: null, is_central: true } as Note);
    out.made.push(`created folder "${name}"`);
    return made.folderId;
  };
  const reps: { literal: string; token: string }[] = [];
  for (const l of links) {
    if (l.kind === 'folder') {
      if (l.id && !folders.some((f) => f.id === l.id)) throw new PlanError(`The folder "${l.name}" was deleted.`);
      reps.push({ literal: l.literal, token: token('f', l.id ?? folderFor(l.name), l.name) });
    } else if (l.kind === 'note') {
      let id = l.id;
      if (id && !notes.some((n) => n.id === id)) throw new PlanError(`The note "${l.title}" was deleted.`);
      if (!id) {
        const folderId = l.folderId && folders.some((f) => f.id === l.folderId) ? l.folderId : folderFor(l.folderName);
        const key = `${folderId}|${l.title.toLowerCase()}`;
        const existing = notes.find((n) => n.folder_id === folderId && n.title !== null && eq(n.title, l.title));
        if (existing) id = existing.id;
        else if (newNotes.has(key)) id = newNotes.get(key)!;
        else {
          const problem = noteTitleProblem(l.title, folderId, folders, notes);
          if (problem) throw new PlanError(`${problem}.`);
          const made = newNoteOps(env, folderId, l.title);
          out.pre.push(...made.ops);
          newNotes.set(key, made.noteId);
          notes.push({ id: made.noteId, folder_id: folderId, title: l.title, is_central: false } as Note);
          out.made.push(`created note "${l.title}"`);
          id = made.noteId;
        }
      }
      reps.push({ literal: l.literal, token: token('n', id, l.title) });
    } else {
      const spec = parseDateText(l.text);
      if ('error' in spec) throw new PlanError(spec.error);
      const v = resolveDate(spec, today);
      if ('error' in v) throw new PlanError(v.error);
      dates.push(v);
      reps.push({ literal: l.literal, token: token('d', v.start_date, (l.shown ?? l.literal).replace(/^@/, '')) });
    }
  }
  out.text = applyTokens(content.text ?? '', reps);
  return out;
}

function dateOps(env: Env, versionId: string, entryId: string, dates: DateValue[]): Op[] {
  const now = env.now();
  return dates.map((v) => ({
    t: 'note_dates' as const,
    op: 'insert' as const,
    row: { id: env.newId(), version_id: versionId, entry_id: entryId, ...v, created_at: now, updated_at: now },
  }));
}

function extrasNote(x: Extras) {
  const parts = [...x.made];
  if (x.dates.length) parts.push(`dated ${x.dates.map((d) => describeDate(d, env0Today())).join('; ')}`);
  return parts.length ? ` (${parts.join(', ')})` : '';
}
let todayForReplies = '';
const env0Today = () => todayForReplies || localToday();

export interface Ctx {
  /** home = home chat / texting number; folder = a folder's chat (central note); note = an open note */
  mode: 'home' | 'folder' | 'note';
  /** The current folder (at home: the home folder, main unless changed in Settings). */
  folderId: string;
  /** The open note (note mode only). */
  noteId?: string | null;
  /** Side for the next bubble. */
  side: Side;
  /** The version on screen (note mode); bubbles go there instead of the current version. */
  versionId?: string | null;
  /** Bubble picked with "Merge into this". */
  mergeTargetId?: string | null;
}

export interface Plan {
  ok: boolean;
  ops: Op[];
  reply: string;
  /** Things the app does itself rather than as row changes (pins live in settings; undo uses the undo log). */
  effect?: { pin: string } | { unpin: string } | { undo: true };
  /** Where the reply's "Open" link goes. */
  open?: { folderId: string; noteId?: string };
  /** Switch the screen there now (spec: switching to a folder or note by name). */
  navigate?: boolean;
  /** The note whose current version received a bubble, if any. */
  landedNoteId?: string;
}

export const FOLDER_COLORS = ['#7aa7d9', '#8cc7a1', '#e3a76f', '#c792ea', '#e57c7c', '#6cc3c9', '#d4b85a', '#9aa5b1', '#5b7cfa', '#f08ab8', '#4cb782', '#ff9f43'];

const eq = (a: string | null | undefined, b: string) => (a ?? '').toLowerCase() === b.toLowerCase();
const fail = (reply: string): Plan => ({ ok: false, ops: [], reply });
const hasContent = (c: Content) => c.text !== null || c.list !== null || (c.media?.length ?? 0) > 0 || (c.dates?.length ?? 0) > 0;

export function folderPath(folderId: string, folders: Folder[]): string[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const out: string[] = [];
  let cur: Folder | undefined = byId.get(folderId);
  for (let i = 0; cur && i < 64; i++) {
    out.unshift(cur.name);
    cur = cur.parent_folder_id ? byId.get(cur.parent_folder_id) : undefined;
  }
  return out;
}

/** Human label for a note, e.g. `"plan" in ideas` or `ideas (central)`. */
export function noteLabel(note: Note, folders: Folder[]) {
  const folder = folders.find((f) => f.id === note.folder_id);
  const fname = folder ? `"${folder.name}"` : 'a folder';
  return note.is_central ? `${fname} (central)` : `"${note.title}" in ${fname}`;
}

function snippet(s: string, n = 24) {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? one.slice(0, n - 1) + '…' : one;
}

export function newFolderOps(env: Env, name: string, parentId: string | null, color?: string) {
  const now = env.now();
  const folderId = env.newId();
  const centralId = env.newId();
  const versionId = env.newId();
  const ops: Op[] = [
    {
      t: 'folders',
      op: 'insert',
      row: {
        id: folderId, owner_id: env.userId, parent_folder_id: parentId, name,
        color: color ?? FOLDER_COLORS[Math.floor(Math.random() * FOLDER_COLORS.length)],
        avatar: null, pinned: false, is_shared: false, is_main: false, created_at: now, updated_at: now,
      },
    },
    {
      t: 'notes',
      op: 'insert',
      row: {
        id: centralId, folder_id: folderId, author_id: env.userId, type: 'chat', title: null,
        is_central: true, pinned: false, created_at: now, updated_at: now,
      },
    },
    {
      t: 'note_versions',
      op: 'insert',
      row: { id: versionId, note_id: centralId, version_number: 1, label: null, is_current: true, created_at: now, updated_at: now },
    },
  ];
  return { ops, folderId, centralId, versionId };
}

export function newNoteOps(env: Env, folderId: string, title: string) {
  const now = env.now();
  const noteId = env.newId();
  const versionId = env.newId();
  const ops: Op[] = [
    {
      t: 'notes',
      op: 'insert',
      row: {
        id: noteId, folder_id: folderId, author_id: env.userId, type: 'chat', title,
        is_central: false, pinned: false, created_at: now, updated_at: now,
      },
    },
    {
      t: 'note_versions',
      op: 'insert',
      row: { id: versionId, note_id: noteId, version_number: 1, label: null, is_current: true, created_at: now, updated_at: now },
    },
  ];
  return { ops, noteId, versionId };
}

/** Ops that put a message's content into a version. `existing` is that version's entries (empty for a new version). */
async function contentOps(
  env: Env,
  lookup: Lookup,
  versionId: string,
  existing: Entry[],
  content: Content,
  side: Side,
): Promise<{ ops: Op[]; what: string }> {
  const x = await prepExtras(env, lookup, content);
  const r = await contentOpsInner(env, lookup, versionId, existing, { ...content, text: x.text }, side);
  return {
    ops: [...x.pre, ...r.ops, ...dateOps(env, versionId, r.entryId, x.dates)],
    what: r.what + extrasNote(x),
  };
}

async function contentOpsInner(
  env: Env,
  lookup: Lookup,
  versionId: string,
  existing: Entry[],
  content: Content,
  side: Side,
): Promise<{ ops: Op[]; what: string; entryId: string }> {
  const now = env.now();
  if (content.media?.length) {
    const entryId = env.newId();
    const ops: Op[] = [
      {
        t: 'entries', op: 'insert',
        row: {
          id: entryId, version_id: versionId, author_id: env.userId, side, type: 'media',
          body: content.text ?? '', created_at: now, edited_at: null, updated_at: now,
        },
      },
      ...content.media.map((m, i): Op => ({
        t: 'media', op: 'insert',
        row: {
          id: m.id, entry_id: entryId, note_id: null, uploader_id: env.userId, type: m.type, mime: m.mime,
          position: i, original_name: m.original_name, display: {}, width: null, height: null, duration_ms: null,
          size_bytes: m.size_bytes, display_bytes: 0, placeholder: null, caption: null, lossless: false,
          status: 'pending', created_at: now, updated_at: now,
        },
      })),
    ];
    return { ops, entryId, what: `Added ${describeMedia(content.media)}${content.text ? ' with your caption' : ''}` };
  }
  if (content.list) {
    const list = existing.find((e) => e.type === 'checklist' && eq(e.body, content.list!.name));
    if (list) {
      const items = await lookup.items(list.id);
      let pos = items.reduce((m, i) => Math.max(m, i.position), -1);
      const ops: Op[] = content.list.items.map((text) => ({
        t: 'entry_items', op: 'insert',
        row: { id: env.newId(), entry_id: list.id, text, done: false, position: ++pos, created_at: now, updated_at: now },
      }));
      const n = content.list.items.length;
      return { ops, entryId: list.id, what: `Added ${n} item${n === 1 ? '' : 's'} to list "${list.body}"` };
    }
    const entryId = env.newId();
    const ops: Op[] = [
      {
        t: 'entries', op: 'insert',
        row: {
          id: entryId, version_id: versionId, author_id: env.userId, side, type: 'checklist',
          body: content.list.name, created_at: now, edited_at: null, updated_at: now,
        },
      },
      ...content.list.items.map((text, i): Op => ({
        t: 'entry_items', op: 'insert',
        row: { id: env.newId(), entry_id: entryId, text, done: false, position: i, created_at: now, updated_at: now },
      })),
    ];
    const n = content.list.items.length;
    return { ops, entryId, what: `Started list "${content.list.name}" (${n} item${n === 1 ? '' : 's'})` };
  }
  const entryId = env.newId();
  const ops: Op[] = [
    {
      t: 'entries', op: 'insert',
      row: {
        id: entryId, version_id: versionId, author_id: env.userId, side, type: 'text',
        body: content.text ?? '', created_at: now, edited_at: null, updated_at: now,
      },
    },
  ];
  return { ops, entryId, what: content.text ? 'Added your message' : 'Added the date' };
}

export function describeMedia(media: { type: 'image' | 'video' }[]) {
  const photos = media.filter((m) => m.type === 'image').length;
  const videos = media.length - photos;
  const part = (n: number, one: string, many: string) => (n === 1 ? `a ${one}` : `${n} ${many}`);
  return [photos && part(photos, 'photo', 'photos'), videos && part(videos, 'video', 'videos')].filter(Boolean).join(' and ');
}

/** Puts attached photos/videos into a parsed message. */
function attachMedia(parsed: Parsed, media: MediaDraft[]): Parsed {
  const withMedia = (c: Content): Content => ({ ...c, media });
  const listError: Parsed = { kind: 'error', message: "A list can't have photos attached. Send the photos as their own message." };
  if ('content' in parsed && parsed.content?.list) return listError;
  if (parsed.kind === 'target' && !('error' in parsed.whole) && parsed.whole.list) return listError;
  switch (parsed.kind) {
    case 'empty':
      return { kind: 'content', content: { text: null, list: null, media } };
    case 'content':
      return {
        ...parsed,
        content: withMedia(parsed.content),
        ifFolder: parsed.ifFolder && { ...parsed.ifFolder, content: withMedia(parsed.ifFolder.content) },
      };
    case 'target':
      return { ...parsed, content: withMedia(parsed.content), whole: 'error' in parsed.whole ? parsed.whole : withMedia(parsed.whole) };
    case 'createFolder':
    case 'createNote':
      return { ...parsed, content: withMedia(parsed.content) };
    case 'merge':
      return { kind: 'error', message: "Photos and videos can't be merged into a bubble. Send them on their own." };
    default:
      return parsed;
  }
}

/** The version that bubbles go to: the one on screen, else the current one. */
async function targetVersion(lookup: Lookup, note: Note, ctx?: Ctx) {
  if (ctx?.versionId && ctx.noteId === note.id) {
    const v = (await lookup.versions(note.id)).find((x) => x.id === ctx.versionId);
    if (v) return v;
  }
  return lookup.currentVersion(note.id);
}

/** "v2 of 3" numbering: position among the note's versions, oldest first. */
export function versionPosition(versions: NoteVersion[], id: string) {
  const sorted = [...versions].sort((a, b) => a.version_number - b.version_number);
  return { index: sorted.findIndex((v) => v.id === id) + 1, count: sorted.length };
}

async function addToNote(env: Env, lookup: Lookup, note: Note, content: Content, side: Side, folders: Folder[], ctx?: Ctx): Promise<Plan> {
  const version = await targetVersion(lookup, note, ctx);
  if (!version) return fail('That note has no current version yet. Nothing saved.');
  const existing = await lookup.entries(version.id);
  const { ops, what } = await contentOps(env, lookup, version.id, existing, content, side);
  return {
    ok: true, ops,
    reply: `${what} to ${noteLabel(note, folders)}.`,
    open: { folderId: note.folder_id, noteId: note.is_central ? undefined : note.id },
    landedNoteId: note.id,
  };
}


export async function planMessage(
  text: string,
  ctx: Ctx,
  lookup: Lookup,
  env: Env,
  media?: MediaDraft[],
  links?: LinkDraft[],
): Promise<Plan> {
  // picked links are hidden from the parser so "#work" in a sentence isn't read as a command
  let masked = text;
  const hidden: LinkDraft[] = [];
  for (const [i, l] of (links ?? []).entries()) {
    const at = masked.indexOf(l.literal);
    if (at === -1) continue;
    const mark = `\uE000${i}\uE001`;
    masked = masked.slice(0, at) + mark + masked.slice(at + l.literal.length);
    hidden.push({ ...l, literal: mark, shown: l.literal } as LinkDraft);
  }
  let parsed = parseMessage(masked, ctx.mode === 'home' ? 'home' : 'inline');
  if (media?.length) parsed = attachMedia(parsed, media);
  if (hidden.length) parsed = attachLinks(parsed, hidden);
  todayForReplies = env.today?.() ?? localToday();
  try {
    return await planParsed(parsed, ctx, lookup, env);
  } catch (e) {
    if (e instanceof PlanError) return fail(`${e.message} Nothing saved.`);
    throw e;
  }
}

/** Puts the composer's links on every content the message could become. */
function attachLinks(parsed: Parsed, links: LinkDraft[]): Parsed {
  const add = (c: Content): Content => ({ ...c, links });
  switch (parsed.kind) {
    case 'content':
      return { ...parsed, content: add(parsed.content), ifFolder: parsed.ifFolder && { ...parsed.ifFolder, content: add(parsed.ifFolder.content) } };
    case 'target':
      return { ...parsed, content: add(parsed.content), whole: 'error' in parsed.whole ? parsed.whole : add(parsed.whole) };
    case 'createFolder':
    case 'createNote':
    case 'newVersion':
    case 'merge':
      return { ...parsed, content: add(parsed.content) };
    default:
      return parsed;
  }
}

export async function planParsed(parsed: Parsed, ctx: Ctx, lookup: Lookup, env: Env): Promise<Plan> {
  const folders = await lookup.folders();
  const notes = await lookup.notes();
  const findFolder = (name: string) => folders.find((f) => eq(f.name, name));
  const titled = notes.filter((n) => !n.is_central);
  const central = (folderId: string) => notes.find((n) => n.folder_id === folderId && n.is_central);
  const fname = (id: string) => `"${folders.find((f) => f.id === id)?.name ?? '?'}"`;

  switch (parsed.kind) {
    case 'empty':
      return fail('');
    case 'error':
      return fail(`${parsed.message} Nothing saved.`);
    case 'undo':
      return { ok: true, ops: [], reply: 'Undo', effect: { undo: true } };
    case 'pin':
      return { ok: true, ops: [], reply: `Pinned the search "${parsed.term}".`, effect: { pin: parsed.term } };
    case 'unpin':
      return { ok: true, ops: [], reply: `Unpinned the search "${parsed.term}".`, effect: { unpin: parsed.term } };
    case 'newVersion': {
      let note: Note | undefined;
      if (parsed.title === '') {
        note = ctx.mode === 'note' && ctx.noteId ? notes.find((n) => n.id === ctx.noteId) : undefined;
        if (!note || note.is_central) return fail('Open a note first, or type ~ and the note title. Nothing saved.');
      } else {
        let found = titled.filter((n) => eq(n.title, parsed.title));
        if (parsed.folder !== null) {
          const f = findFolder(parsed.folder);
          if (!f) return fail(`No folder named "${parsed.folder}". Nothing saved.`);
          found = found.filter((n) => n.folder_id === f.id);
        } else if (ctx.mode !== 'home') {
          const here = found.filter((n) => n.folder_id === ctx.folderId);
          if (here.length) found = here;
        }
        if (found.length === 0) {
          return fail(`No note named "${parsed.title}"${parsed.folder !== null ? ` in "${parsed.folder}"` : ''}. Nothing saved.`);
        }
        if (found.length > 1) {
          const where = found.map((n) => fname(n.folder_id)).join(', ');
          return fail(`"${parsed.title}" is in several folders (${where}). Send it as "folder ~${parsed.title}". Nothing saved.`);
        }
        note = found[0];
      }
      if (note.type !== 'chat') return fail("Whiteboards don't have versions. Nothing saved.");
      const vs = await lookup.versions(note.id);
      const cur = vs.find((v) => v.is_current);
      const now = env.now();
      const versionId = env.newId();
      const number = Math.max(0, ...vs.map((v) => v.version_number)) + 1;
      // the old current version stops being current first (only one may be current)
      const ops: Op[] = [];
      if (cur) ops.push({ t: 'note_versions', op: 'update', row: { id: cur.id, is_current: false } });
      ops.push({
        t: 'note_versions',
        op: 'insert',
        row: { id: versionId, note_id: note.id, version_number: number, label: null, is_current: true, created_at: now, updated_at: now },
      });
      const label = `v${vs.length + 1} of ${noteLabel(note, folders)}`;
      if (!hasContent(parsed.content)) {
        return { ok: true, ops, reply: `Started ${label}. It's empty.`, open: { folderId: note.folder_id, noteId: note.id } };
      }
      const c = await contentOps(env, lookup, versionId, [], parsed.content, ctx.side);
      return {
        ok: true,
        ops: [...ops, ...c.ops],
        reply: `Started ${label} and ${c.what.charAt(0).toLowerCase() + c.what.slice(1)} to it.`,
        open: { folderId: note.folder_id, noteId: note.id },
        landedNoteId: note.id,
      };
    }

    case 'createFolder': {
      let parentId: string | null = null;
      if (parsed.parent !== null) {
        const parent = findFolder(parsed.parent);
        if (!parent) return fail(`No folder named "${parsed.parent}". Nothing saved.`);
        parentId = parent.id;
      }
      const problem = folderNameProblem(parsed.name, folders, titled);
      if (problem) return fail(`${problem}. Nothing saved.`);
      const made = newFolderOps(env, parsed.name, parentId);
      const where = parentId ? ` inside ${fname(parentId)}` : '';
      if (!hasContent(parsed.content)) {
        return { ok: true, ops: made.ops, reply: `Created folder "${parsed.name}"${where}.`, open: { folderId: made.folderId } };
      }
      const c = await contentOps(env, lookup, made.versionId, [], parsed.content, ctx.side);
      return {
        ok: true,
        ops: [...made.ops, ...c.ops],
        reply: `Created folder "${parsed.name}"${where} and ${c.what.charAt(0).toLowerCase() + c.what.slice(1)} to its central note.`,
        open: { folderId: made.folderId },
        landedNoteId: made.centralId,
      };
    }

    case 'createNote': {
      let folderId = ctx.folderId;
      if (parsed.folder !== null) {
        const f = findFolder(parsed.folder);
        if (!f) return fail(`No folder named "${parsed.folder}". Nothing saved.`);
        folderId = f.id;
      }
      const problem = noteTitleProblem(parsed.title, folderId, folders, notes);
      if (problem) {
        const exists = titled.some((n) => n.folder_id === folderId && eq(n.title, parsed.title));
        const hint = exists ? ` Send "${folders.find((f) => f.id === folderId)?.name} ${parsed.title}" to add to it.` : '';
        return fail(`${problem}.${hint} Nothing saved.`);
      }
      const made = newNoteOps(env, folderId, parsed.title);
      if (!hasContent(parsed.content)) {
        return { ok: true, ops: made.ops, reply: `Created note "${parsed.title}" in ${fname(folderId)}.`, open: { folderId, noteId: made.noteId } };
      }
      const c = await contentOps(env, lookup, made.versionId, [], parsed.content, ctx.side);
      return {
        ok: true,
        ops: [...made.ops, ...c.ops],
        reply: `Created note "${parsed.title}" in ${fname(folderId)} and ${c.what.charAt(0).toLowerCase() + c.what.slice(1)} to it.`,
        open: { folderId, noteId: made.noteId },
        landedNoteId: made.noteId,
      };
    }

    case 'target': {
      const { name, content } = parsed;
      const contentError = parsed.error;
      // (1) exact folder: switch to it, add any lines to its central note
      const folder = findFolder(name);
      if (folder) {
        const c = central(folder.id);
        if (contentError) return fail(`${contentError} Nothing saved.`);
        if (!hasContent(content) || !c) {
          return { ok: true, ops: [], reply: `Switched to "${folder.name}".`, open: { folderId: folder.id }, navigate: true };
        }
        const plan = await addToNote(env, lookup, c, content, ctx.side, folders);
        return { ...plan, reply: plan.reply.replace(/\.$/, '') + ' and switched there.', navigate: true };
      }
      // (2) "folder title"
      const words = name.split(' ');
      for (let i = 1; i < words.length; i++) {
        const f = findFolder(words.slice(0, i).join(' '));
        if (!f) continue;
        const title = words.slice(i).join(' ');
        const note = titled.find((n) => n.folder_id === f.id && eq(n.title, title));
        if (note) return noteTarget(note);
      }
      // (3)/(4) note title
      const matches = titled.filter((n) => eq(n.title, name));
      if (matches.length === 1) return noteTarget(matches[0]);
      if (matches.length > 1) {
        const where = matches.map((n) => folders.find((f) => f.id === n.folder_id)?.name ?? '?').join(', ');
        return fail(`"${name}" is a note in several folders (${where}). Resend as "folder ${name}". Nothing saved.`);
      }
      // (5) not a folder or note name: the whole message goes into the home
      // folder's chat (main unless another folder is set as home) and opens it
      const home = folders.find((f) => f.id === ctx.folderId) ?? folders.find((f) => f.is_main);
      const homeCentral = home && central(home.id);
      if (!home || !homeCentral) return fail('Your home folder hasn’t synced to this device yet. Nothing saved.');
      if ('error' in parsed.whole) return fail(`${parsed.whole.error} Nothing saved.`);
      const plan = await addToNote(env, lookup, homeCentral, parsed.whole, ctx.side, folders);
      return { ...plan, open: { folderId: home.id }, navigate: plan.ok };

      async function noteTarget(note: Note): Promise<Plan> {
        if (contentError) return fail(`${contentError} Nothing saved.`);
        if (!hasContent(content)) {
          return {
            ok: true, ops: [], reply: `Opened ${noteLabel(note, folders)}.`,
            open: { folderId: note.folder_id, noteId: note.id }, navigate: true,
          };
        }
        return addToNote(env, lookup, note, content, ctx.side, folders);
      }
    }

    case 'content': {
      if (parsed.ifFolder && findFolder(parsed.ifFolder.folder)) {
        const f = parsed.ifFolder;
        const as: Parsed =
          f.command === 'createFolder'
            ? { kind: 'createFolder', parent: f.folder, name: f.name, content: f.content }
            : f.command === 'createNote'
              ? { kind: 'createNote', folder: f.folder, title: f.name, content: f.content }
              : { kind: 'newVersion', folder: f.folder, title: f.name, content: f.content };
        return planParsed(as, ctx, lookup, env);
      }
      if (parsed.error) return fail(`${parsed.error} Nothing saved.`);
      const note = ctx.mode === 'note' && ctx.noteId ? notes.find((n) => n.id === ctx.noteId) : central(ctx.folderId);
      if (!note) return fail('That note is not available on this device yet. Nothing saved.');
      const plan = await addToNote(env, lookup, note, parsed.content, ctx.side, folders, ctx);
      // photos sent on their own from the home chat open the home folder, like text does
      return ctx.mode === 'home' ? { ...plan, open: { folderId: note.folder_id }, navigate: plan.ok } : plan;
    }

    case 'merge': {
      if (ctx.mode === 'home') return fail('Open a note first, then use + to merge into a bubble. Nothing saved.');
      const note = ctx.mode === 'note' && ctx.noteId ? notes.find((n) => n.id === ctx.noteId) : central(ctx.folderId);
      const version = note && (await targetVersion(lookup, note, ctx));
      if (!note || !version) return fail('Nothing to merge into. Nothing saved.');
      const entries = (await lookup.entries(version.id)).filter((e) => e.type === 'text' || e.type === 'checklist');
      const target =
        entries.find((e) => e.id === ctx.mergeTargetId) ??
        [...entries].sort((a, b) => a.created_at.localeCompare(b.created_at)).at(-1);
      if (!target) return fail('There is no bubble to merge into yet. Nothing saved.');
      const now = env.now();
      const x = await prepExtras(env, lookup, parsed.content);
      const c = { ...parsed.content, text: x.text };
      const extra = [...x.pre];
      const dated = dateOps(env, version.id, target.id, x.dates);
      if (target.type === 'text') {
        if (c.list) return fail("A checklist can't be merged into a text bubble. Nothing saved.");
        const body = c.text ? (target.body ? `${target.body}\n${c.text}` : c.text) : target.body;
        return {
          ok: true,
          ops: [...extra, ...(c.text ? [{ t: 'entries', op: 'update', row: { id: target.id, body, edited_at: now } } as Op] : []), ...dated],
          reply: `Merged into the bubble "${snippet(plainText(target.body) || 'date')}"${extrasNote(x)}.`,
          landedNoteId: note.id,
        };
      }
      if (!c.text && !c.list && dated.length) {
        return { ok: true, ops: [...extra, ...dated], reply: `Added ${extrasNote(x).slice(2, -1)} to list "${target.body}".`, landedNoteId: note.id };
      }
      const newItems = (c.list ? c.list.items : (c.text ?? '').split('\n'))
        .map((s) => s.replace(/^\s*-\s?/, '').trim())
        .filter(Boolean)
        // a repeated list name on the first line is not an item
        .filter((s, i) => !(i === 0 && eq(target.body, s)));
      if (newItems.length === 0) return fail('Nothing to add to the list. Nothing saved.');
      const items = await lookup.items(target.id);
      let pos = items.reduce((m, i) => Math.max(m, i.position), -1);
      return {
        ok: true,
        ops: [
          ...extra,
          ...newItems.map((t): Op => ({
            t: 'entry_items', op: 'insert',
            row: { id: env.newId(), entry_id: target.id, text: t, done: false, position: ++pos, created_at: now, updated_at: now },
          })),
          ...dated,
        ],
        reply: `Merged ${newItems.length} item${newItems.length === 1 ? '' : 's'} into list "${target.body}".`,
        landedNoteId: note.id,
      };
    }
  }
}
