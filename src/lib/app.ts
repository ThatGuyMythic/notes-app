// App-level wiring: the signed-in user, the sync engine, sending messages,
// and the actions behind the hold menus.
import { LockedError, Vault } from './vault';
import { biometricOff } from './biometric';
import { lockFolderOps, lockNoteOps, openBoard, sealBoard, sealOps, unlockFolderOps, unlockNoteOps } from './locks';
import { backend } from '../services/backend';
import { folderNameProblem, nameProblem, noteTitleProblem, wouldCycle } from '../shared/naming';
import { newFolderOps, newNoteOps, planMessage, type Ctx, type Env } from '../shared/resolver';
import type { Entry, MediaDraft, Op, Pin, Prefs, Side } from '../shared/types';
import { clearLocal, db, getMeta, setMeta } from './db';
import { localLookup } from './lookup';
import type { ViewFolder } from './folders';
import { commit, setSealer, SyncEngine } from './sync';
import { MediaEngine } from './media/engine';
import { mediaType, originalName } from './media/plan';
import { type ExportScope, planExport, writeExport } from './export';
import type { LinkDraft } from '../shared/links';
import { addDays, daysBetween, type DateValue } from '../shared/dates';
import { playSound } from './sounds';
import { newWhiteboardOps, queueWhiteboardSave } from './whiteboards';
import { deleteVersionOps, newVersionOps } from './versions';
import { latestUndoable, planUndo, UNDO_WINDOW_MS, undoRecordFor, undoReply } from './undo';

export const sync = new SyncEngine(db, backend);
// someone else's new message arrived while the app is open: the "received" sound
sync.onNewEntries = (rows) => {
  const me = currentUser();
  if (me && rows.some((r) => r.author_id !== me)) playSound('receive');
};
export const media = new MediaEngine(db, sync);
export const vault = new Vault({
  rpc: (fn, args) => backend.rpc(fn, args),
  vaultRow: async () => (backend.vaultRow ? backend.vaultRow() : null),
});
setSealer((ops) => sealOps(db, vault, ops));
media.crypt = vault;
// once locked again: opened locked photos are forgotten, and waiting uploads go on once it opens
const sealedMedia = new Set<string>();
vault.onChange((open) => {
  if (open) return media.kick(0);
  void db.media.filter((m) => !!m.sealed).primaryKeys().then((ids) => {
    sealedMedia.clear();
    ids.forEach((id) => sealedMedia.add(id as string));
    media.forgetOpened((id) => sealedMedia.has(id));
  });
});
// locked notes lock again a minute after Kitt goes into the background
if (typeof document !== 'undefined') {
  let hiddenAt = 0;
  let t: ReturnType<typeof setTimeout> | undefined;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      hiddenAt = Date.now();
      t = setTimeout(() => vault.lock(), 60_000);
    } else {
      clearTimeout(t);
      if (hiddenAt && Date.now() - hiddenAt > 60_000) vault.lock();
    }
  });
}

let userId: string | null = null;
export const currentUser = () => userId;

const toastListeners = new Set<(msg: string) => void>();
export function onToast(fn: (msg: string) => void) {
  toastListeners.add(fn);
  return () => {
    toastListeners.delete(fn);
  };
}
export function toast(msg: string) {
  toastListeners.forEach((fn) => fn(msg));
}
sync.onRejected = toast;
// after each sync, copies kept from a shared folder start fetching their files
let lastSeenSync: string | null = null;
sync.subscribe(() => {
  const st = sync.getStatus();
  if (!st.syncing && st.lastSyncAt && st.lastSyncAt !== lastSeenSync && userId) {
    lastSeenSync = st.lastSyncAt;
    void media.adoptCopies(userId);
  }
});
media.onError = toast;
let prefsCache: Prefs = {};
media.getPrefs = () => prefsCache;
/** Keeps the media engine's copy of settings current (called by the UI). */
export function setPrefsCache(p: Prefs) {
  prefsCache = p;
}

const uuid = () => crypto.randomUUID();

function env(): Env {
  if (!userId) throw new Error('Not signed in');
  return { userId, now: () => new Date().toISOString(), newId: uuid };
}

/** Called when auth state is known. Clears local data if another account signs in. */
export async function startSession(id: string) {
  const previous = await getMeta<string>('userId');
  if (previous && previous !== id) await clearLocal();
  await setMeta('userId', id);
  userId = id;
  void loadRoles(id);
  sync.kick(0);
  media.kick(1000);
  // other devices' changes arrive within a second or two instead of on the 30-second check
  stopRemote?.();
  stopRemote = backend.onRemoteChange?.(() => sync.kick(400)) ?? null;
}
let stopRemote: (() => void) | null = null;

// ---- account roles (admin-only features) ----
let roles: string[] = [];
const roleWatchers = new Set<() => void>();
/** True when this account has the admin role (set in the database, not from the app). */
export const isAdmin = () => roles.includes('admin');
export function watchRoles(cb: () => void) {
  roleWatchers.add(cb);
  return () => void roleWatchers.delete(cb);
}
function setRoles(next: string[]) {
  roles = next;
  roleWatchers.forEach((cb) => cb());
}
async function loadRoles(id: string) {
  // remembered on this device so admin features show offline and right away
  const key = `kitt-roles:${id}`;
  try { setRoles(JSON.parse(localStorage.getItem(key) ?? '[]')); } catch { setRoles([]); }
  try {
    const fresh = (await backend.myRoles?.()) ?? [];
    if (userId !== id) return;
    try { localStorage.setItem(key, JSON.stringify(fresh)); } catch { /* storage full or blocked */ }
    setRoles(fresh);
  } catch { /* offline: keep the remembered roles */ }
}

/** Signed out. Keeps this device's notes when the sign-in simply expired (`keepData`),
 *  so unsent changes go up after signing in again as the same person. */
export async function endSession(keepData = false) {
  vault.lock();
  if (!keepData && userId) biometricOff(userId);
  stopRemote?.();
  stopRemote = null;
  userId = null;
  setRoles([]);
  if (!keepData) await clearLocal();
}

/** Set when the sign-in stopped working on its own (not the Sign out button). */
export let signInExpired = false;
backend.onAuthLost?.(() => {
  signInExpired = true;
});

let wired = false;
export function wireSyncTriggers() {
  if (wired) return;
  wired = true;
  window.addEventListener('online', () => {
    sync.kick(0);
    media.kick(500);
  });
  window.addEventListener('offline', () => sync.kick(0));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') sync.kick(0);
  });
  setInterval(() => sync.kick(0), 30_000);
}

// ---------------------------------------------------------------------------
// Sending a chat message

export interface View {
  /** Reply thread key: "home" or "n:<noteId>". */
  thread: string;
  /** The note whose bubbles this chat shows. */
  displayedNoteId: string | null;
}

export async function sendMessage(text: string, ctx: Ctx, view: View, files: File[] = [], links: LinkDraft[] = []) {
  const e = env();
  const drafts: (MediaDraft & { file: File })[] = [];
  for (const file of files) {
    const type = mediaType(file.type, file.name);
    if (!type) continue;
    drafts.push({ id: uuid(), type, mime: file.type || (type === 'image' ? 'image/jpeg' : 'video/mp4'), original_name: originalName(file.name, file.type), size_bytes: file.size, file });
  }
  let plan = await planMessage(text, ctx, localLookup(db, e.userId), e, drafts.map(({ file: _f, ...d }) => d), links);
  if (!plan.ok && !plan.reply) return plan; // empty message
  if (plan.effect) plan = { ...plan, ...(await runEffect(plan.effect, view.thread)) };
  const msgId = uuid();
  const landedHere = plan.landedNoteId !== undefined && plan.landedNoteId === view.displayedNoteId;
  // A message that simply landed in the chat you're looking at needs no reply:
  // the bubble is the answer. Replies stay for anything that went elsewhere,
  // created something, or failed.
  const replyId =
    plan.ok && landedHere
      ? undefined
      : await db.replies.add({
          thread: view.thread,
          msgId,
          echo: landedHere ? undefined : text.trim(),
          text: plan.reply,
          status: plan.ok ? 'ok' : 'error',
          open: landedHere ? undefined : plan.open,
          created_at: new Date(Date.now() + 1).toISOString(),
        });
  let undoable = false;
  if (plan.ops.length) {
    let inverse: Op[];
    try {
      inverse = await commit(db, plan.ops, msgId, replyId);
    } catch (err) {
      // a locked note while the vault is shut, or a photo for a locked note
      const reply = err instanceof LockedError ? 'That’s a locked note. Unlock it, then send again.' : (err as Error).message;
      if (replyId !== undefined) await db.replies.update(replyId, { text: reply, status: 'error', open: undefined });
      else await db.replies.add({ thread: view.thread, msgId, echo: text.trim(), text: reply, status: 'error', created_at: new Date(Date.now() + 1).toISOString() });
      undoOffer.set(null);
      return { ...plan, ok: false, reply };
    }
    sync.kick();
    if (plan.ok) for (const d of drafts) await media.addOriginal(d, d.file);
    const rec = plan.ok ? undoRecordFor(msgId, plan.ops, inverse, view.thread, replyId) : null;
    if (rec) {
      await db.undo_log.put(rec);
      undoable = true;
      // old records are useless after a minute
      await db.undo_log.where('at').below(Date.now() - 10 * UNDO_WINDOW_MS).delete();
    }
  }
  undoOffer.set(undoable ? { msgId, until: Date.now() + UNDO_BUTTON_MS } : null);
  return { ...plan, msgId: undoable ? msgId : undefined };
}

/**
 * The Undo button's state: shown for a few seconds after a send, whichever chat
 * it opened. Sending "undo" still works for the full minute.
 */
export const UNDO_BUTTON_MS = 5_000;
type Offer = { msgId: string; until: number } | null;
let offer: Offer = null;
const offerSubs = new Set<() => void>();
export const undoOffer = {
  get: (): Offer => offer,
  set(o: Offer) {
    offer = o;
    offerSubs.forEach((f) => f());
  },
  subscribe(f: () => void) {
    offerSubs.add(f);
    return () => {
      offerSubs.delete(f);
    };
  },
};

/** pin / unpin / undo sent as messages. */
async function runEffect(effect: NonNullable<Awaited<ReturnType<typeof planMessage>>['effect']>, thread: string) {
  if ('undo' in effect) {
    const r = await undoMessage(undefined, thread);
    return { ok: r.ok, reply: r.reply };
  }
  if ('pin' in effect) {
    const err = await pinSearch(effect.pin);
    return err ? { ok: false, reply: `${err} Nothing saved.` } : {};
  }
  const pins = await currentPins();
  const term = effect.unpin.toLowerCase();
  if (!pins.some((p) => p.kind === 'search' && p.term.toLowerCase() === term)) {
    return { ok: false, reply: `There is no pinned search "${effect.unpin}".` };
  }
  await savePrefs({ pins: pins.filter((p) => !(p.kind === 'search' && p.term.toLowerCase() === term)) });
  return {};
}

/**
 * Undo a message (the latest one when msgId is not given) within 60 seconds.
 * Its original reply is replaced by the result.
 */
export async function undoMessage(msgId?: string, thread?: string): Promise<{ ok: boolean; reply: string }> {
  const rec = msgId ? await db.undo_log.get(msgId) : await latestUndoable(db);
  if (!rec || rec.used || Date.now() - rec.at > UNDO_WINDOW_MS + 5000) {
    const reply = 'Nothing to undo. Only the last minute can be undone.';
    if (msgId) toast(reply);
    return { ok: false, reply };
  }
  const { ops, kept } = await planUndo(db, rec);
  await db.undo_log.update(rec.msgId, { used: true });
  if (offer?.msgId === rec.msgId) undoOffer.set(null);
  if (ops.length) {
    await commit(db, ops, uuid());
    sync.kick();
    media.markDirty();
  }
  const reply = undoReply(kept);
  if (rec.replyId) await db.replies.delete(rec.replyId);
  // a button undo reports in the chat it came from; an "undo" message gets its own reply
  if (msgId) {
    await db.replies.add({ thread: thread ?? rec.thread, msgId: uuid(), text: reply, status: 'ok', created_at: new Date().toISOString() });
  }
  return { ok: true, reply };
}

async function currentPins() {
  const s = await db.settings.get(env().userId);
  return s?.prefs?.pins ?? [];
}

export async function pinSearch(term: string): Promise<string | null> {
  term = term.trim();
  if (!term) return 'Type something to pin.';
  const pins = await currentPins();
  if (pins.some((p) => p.kind === 'search' && p.term.toLowerCase() === term.toLowerCase())) return `"${term}" is already pinned.`;
  return savePrefs({ pins: [...pins, { kind: 'search', term }] });
}

export async function unpin(pin: Pin) {
  const pins = await currentPins();
  const same = (p: Pin) => (p.kind === 'search' && pin.kind === 'search' ? p.term.toLowerCase() === pin.term.toLowerCase() : p.kind === 'folder' && pin.kind === 'folder' && p.id === pin.id);
  if (pin.kind === 'folder') await run([{ t: 'folders', op: 'update', row: { id: pin.id, pinned: false } }]);
  return savePrefs({ pins: pins.filter((p) => !same(p)) });
}

export async function pinFolder(id: string) {
  const pins = await currentPins();
  await run([{ t: 'folders', op: 'update', row: { id, pinned: true } }]);
  if (pins.some((p) => p.kind === 'folder' && p.id === id)) return null;
  return savePrefs({ pins: [...pins, { kind: 'folder', id }] });
}

export async function reorderPins(pins: Pin[]) {
  return savePrefs({ pins });
}

// ---------------------------------------------------------------------------
// Hold-menu actions. Each returns an error message, or null when done.

async function run(ops: Op[]): Promise<null> {
  await commit(db, ops, uuid());
  sync.kick();
  return null;
}

async function own() {
  const lk = localLookup(db, env().userId);
  return { folders: await lk.folders(), notes: await lk.notes() };
}

export async function renameFolder(id: string, name: string) {
  const { folders, notes } = await own();
  const f = folders.find((x) => x.id === id);
  if (!f) return 'Folder not found.';
  name = name.trim();
  if (name === f.name) return null;
  if ((f as ViewFolder).joined) {
    const { setMyFolderName } = await import('./sharing');
    return setMyFolderName(id, name);
  }
  const problem = folderNameProblem(name, folders, notes.filter((n) => !n.is_central), id);
  if (problem) return problem + '.';
  return run([{ t: 'folders', op: 'update', row: { id, name } }]);
}

export async function moveFolder(id: string, parentId: string | null) {
  const { folders } = await own();
  const f = folders.find((x) => x.id === id);
  if (!f) return 'Folder not found.';
  if (f.is_main) return "The main folder can't be moved.";
  if (wouldCycle(id, parentId, folders)) return "A folder can't move into itself or its sub-folders.";
  if (f.parent_folder_id === parentId) return null;
  return run([{ t: 'folders', op: 'update', row: { id, parent_folder_id: parentId } }]);
}

export async function setFolderLook(id: string, look: { color?: string; avatar?: string | null }) {
  return run([{ t: 'folders', op: 'update', row: { id, ...look } }]);
}

export async function deleteFolder(id: string) {
  const f = await db.folders.get(id);
  if (!f) return 'Folder not found.';
  if (f.is_main) return "The main folder can't be deleted.";
  const r = await run([{ t: 'folders', op: 'delete', id }]);
  media.markDirty();
  return r;
}

export async function renameNote(id: string, title: string) {
  const { folders, notes } = await own();
  const n = notes.find((x) => x.id === id);
  if (!n) return 'Note not found.';
  if (n.is_central) return "The central note can't be renamed.";
  title = title.trim();
  if (title === n.title) return null;
  const problem = noteTitleProblem(title, n.folder_id, folders, notes, id);
  if (problem) return problem + '.';
  return run([{ t: 'notes', op: 'update', row: { id, title } }]);
}

export async function moveNote(id: string, folderId: string) {
  const { folders, notes } = await own();
  const n = notes.find((x) => x.id === id);
  if (!n) return 'Note not found.';
  if (n.is_central) return "The central note can't be moved.";
  if (n.folder_id === folderId) return null;
  const problem = noteTitleProblem(n.title!, folderId, folders, notes, id);
  if (problem) return problem + '.';
  return run([{ t: 'notes', op: 'update', row: { id, folder_id: folderId } }]);
}

/** New version of a note: blank, or a copy of the version on screen (photos and videos included). */
export async function newVersion(noteId: string, copyFrom: string | null): Promise<string | { versionId: string }> {
  const plan = await newVersionOps(db, noteId, { copyFrom, userId: env().userId });
  if (typeof plan === 'string') return plan;
  await commit(db, plan.ops, uuid());
  sync.kick();
  await media.addCopies(plan.mediaCopies);
  return { versionId: plan.versionId };
}

export async function deleteVersion(versionId: string) {
  const ops = await deleteVersionOps(db, versionId);
  if (typeof ops === 'string') return ops;
  await run(ops);
  media.markDirty();
  return null;
}

/** Changes when a date is (its day, time, repeat, reminder). */
export async function updateDate(id: string, v: DateValue) {
  return run([{ t: 'note_dates', op: 'update', row: { id, ...v, repeat: v.repeat ?? null, repeat_until: v.repeat_until ?? null } }]);
}

export async function deleteDate(id: string) {
  return run([{ t: 'note_dates', op: 'delete', id }]);
}

export async function deleteNote(id: string) {
  const n = await db.notes.get(id);
  if (!n) return 'Note not found.';
  if (n.is_central) return "The central note can't be deleted.";
  const r = await run([{ t: 'notes', op: 'delete', id }]);
  media.markDirty();
  return r;
}

/** Every earlier text is kept on the server (see "See edits"). */
export async function editTextEntry(id: string, body: string) {
  if (!body.trim()) return "A bubble can't be empty. Delete it instead.";
  return run([{ t: 'entries', op: 'update', row: { id, body, edited_at: new Date().toISOString() } }]);
}

/** Edit a checklist: `text` is the list name on line 1, then one item per line ("- " optional). */
export async function editChecklist(entry: Entry, text: string) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const name = lines.shift();
  if (!name) return 'A checklist needs a list name on the first line.';
  const wanted = lines.map((l) => l.replace(/^-\s?/, '').trim()).filter(Boolean);
  const current = await Promise.all(
    (await db.entry_items.where('entry_id').equals(entry.id).toArray()).sort((a, b) => a.position - b.position).map(async (i) => ({ ...i, text: await vault.open(i.text) })),
  );
  const now = new Date().toISOString();
  const ops: Op[] = [{ t: 'entries', op: 'update', row: { id: entry.id, body: name, edited_at: now } }];
  const pool = [...current];
  wanted.forEach((t, position) => {
    const i = pool.findIndex((x) => x.text === t);
    if (i >= 0) {
      const item = pool.splice(i, 1)[0];
      if (item.position !== position) ops.push({ t: 'entry_items', op: 'update', row: { id: item.id, position } });
    } else {
      ops.push({ t: 'entry_items', op: 'insert', row: { id: uuid(), entry_id: entry.id, text: t, done: false, position, created_at: now, updated_at: now } });
    }
  });
  for (const left of pool) ops.push({ t: 'entry_items', op: 'delete', id: left.id });
  return run(ops);
}

export async function deleteEntry(id: string) {
  const r = await run([{ t: 'entries', op: 'delete', id }]);
  media.markDirty();
  return r;
}

export async function editCaption(entryId: string, caption: string) {
  return run([{ t: 'entries', op: 'update', row: { id: entryId, body: caption, edited_at: new Date().toISOString() } }]);
}

export async function setEntrySide(id: string, side: Side) {
  return run([{ t: 'entries', op: 'update', row: { id, side } }]);
}

export async function toggleItem(id: string) {
  const item = await db.entry_items.get(id);
  if (!item) return null;
  return run([{ t: 'entry_items', op: 'update', row: { id, done: !item.done } }]);
}

/** Locks or unlocks a note or folder (the vault must be open). Returns a problem, or null. */
export async function setLock(kind: 'note' | 'folder', id: string, locked: boolean): Promise<string | null> {
  const make = kind === 'note' ? (locked ? lockNoteOps : unlockNoteOps) : locked ? lockFolderOps : unlockFolderOps;
  const ops = await make(db, vault, id);
  if (typeof ops === 'string') return ops;
  await commit(db, ops, uuid());
  sync.kick();
  return null;
}

export async function savePrefs(patch: Prefs) {
  const id = env().userId;
  const s = await db.settings.get(id);
  const prefs = { ...(s?.prefs ?? {}), ...patch };
  if (!s) {
    await db.settings.put({ user_id: id, prefs, updated_at: new Date().toISOString() });
  }
  return run([{ t: 'settings', op: 'update', row: { user_id: id, prefs } }]);
}

export { backend };

export async function createFolder(name: string, parentId: string | null) {
  const { folders, notes } = await own();
  name = name.trim();
  const problem = folderNameProblem(name, folders, notes.filter((n) => !n.is_central));
  if (problem) return problem + '.';
  await run(newFolderOps(env(), name, parentId).ops);
  return null;
}

/**
 * Puts the same date (time, reminder, bubble) on other days too. Each copy happens once:
 * a repeating date's copies don't repeat. A range keeps its length.
 */
export async function addDateToDays(dateId: string, days: string[]) {
  const d = await db.note_dates.get(dateId);
  if (!d || !days.length) return 0;
  const e = env();
  const now = e.now();
  const len = d.end_date ? daysBetween(d.start_date, d.end_date) : 0;
  await run(
    [...new Set(days)].map((day) => ({
      t: 'note_dates' as const,
      op: 'insert' as const,
      row: {
        id: e.newId(), version_id: d.version_id, entry_id: d.entry_id,
        start_date: day, end_date: len ? addDays(day, len) : null,
        start_time: d.start_time, end_time: d.end_time,
        repeats_yearly: false, repeat: null, repeat_until: null,
        reminder: d.reminder, reminder_offset: d.reminder_offset,
        created_at: now, updated_at: now,
      },
    })),
  );
  return days.length;
}

export async function setNoteColor(id: string, color: string | null) {
  return run([{ t: 'notes', op: 'update', row: { id, color } }]);
}

export async function setNotePinned(id: string, pinned: boolean) {
  return run([{ t: 'notes', op: 'update', row: { id, pinned } }]);
}

export async function createNote(folderId: string, title: string) {
  const { folders, notes } = await own();
  title = title.trim();
  const problem = noteTitleProblem(title, folderId, folders, notes);
  if (problem) return { error: problem + '.', id: null };
  const made = newNoteOps(env(), folderId, title);
  await run(made.ops);
  return { error: null, id: made.noteId };
}

/**
 * A note as plain text, saved to the device as a .txt file. When both sides are used (a
 * transcript of a chat), each line says who: the name from "Chat with …" (or "Them") on the
 * left, "Me" on the right; in a shared folder, each person's name.
 */
/** The name I go by (for transcripts): my display name, else my username. */
export async function myName(): Promise<string> {
  const me = userId ? await db.profiles.get(userId) : undefined;
  return me?.display_name?.trim() || me?.username || 'Me';
}

export async function downloadNoteText(noteId: string) {
  const note = await db.notes.get(noteId);
  if (!note) return 'Note not found.';
  if (note.locked && !vault.isOpen) return 'That note is locked. Unlock it first.';
  const v = await localLookup(db, env().userId).currentVersion(noteId);
  if (!v) return 'That note is empty.';
  const entries = (await db.entries.where('version_id').equals(v.id).toArray()).sort((a, b) => a.created_at.localeCompare(b.created_at));
  const { plainText } = await import('../shared/links');
  const authors = new Set(entries.map((e) => e.author_id));
  const people = new Map((await db.profiles.toArray()).map((p) => [p.id, p.display_name || p.username]));
  const sides = new Set(entries.map((e) => e.side));
  const them = /^chat with (.+)$/i.exec(note.title ?? '')?.[1]?.trim() || 'Them';
  const me = await myName();
  const { transcriptText, saveTextFile, isDateMark } = await import('./transcript/text');
  const msgs: { side: 'left' | 'right'; text: string; who: string }[] = [];
  for (const e of entries) {
    let text = plainText(await vault.open(e.body), false);
    if (e.type === 'checklist') {
      const items = (await db.entry_items.where('entry_id').equals(e.id).toArray()).sort((a, b) => a.position - b.position);
      const lines = await Promise.all(items.map(async (i) => `${i.done ? '[x]' : '[ ]'} ${await vault.open(i.text)}`));
      text = [text, ...lines].join('\n');
    }
    if (e.type === 'media' && !text) text = '[photo or video]';
    const who = authors.size > 1 ? (e.author_id === env().userId ? me : people.get(e.author_id) ?? 'Someone') : e.side === 'left' ? them : me;
    msgs.push({ side: e.side, text, who });
  }
  const name = (note.title || 'Note').replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'Note';
  // a conversation (two sides, or several people): each message under its person's name
  const conversation = authors.size > 1 || sides.size > 1 || msgs.some((m) => isDateMark(m.text));
  const text = conversation
    ? msgs.map((m) => (isDateMark(m.text) ? transcriptText([m], { conversation: true, them, me }).trim() : `${m.who}\n${m.text}`)).join('\n\n') + '\n'
    : msgs.map((m) => m.text).join('\n') + '\n';
  saveTextFile(name, text);
  return null;
}

/**
 * A note made from a transcript: one bubble per message, on the side it was on screen
 * (the other person on the left, you on the right). A taken name gets a number.
 */
export async function makeTranscriptNote(folderId: string, title: string, messages: { side: 'left' | 'right' | 'center'; text: string; kind?: 'date' | 'media' }[]) {
  const { dateMark } = await import('./transcript/text');
  const { folders, notes } = await own();
  let name = title.trim() || 'Transcript';
  for (let n = 2; noteTitleProblem(name, folderId, folders, notes); n++) {
    if (n > 50) return { error: noteTitleProblem(name, folderId, folders, notes) + '.', id: null };
    name = `${title.trim() || 'Transcript'} (${n})`;
  }
  const made = newNoteOps(env(), folderId, name);
  const t0 = Date.now();
  const ops: Op[] = messages
    .filter((m) => m.text.trim())
    .map((m, i) => {
      const at = new Date(t0 + i).toISOString();
      return {
        t: 'entries' as const,
        op: 'insert' as const,
        // (a day line is kept marked, on my side: notes have two sides)
        row: { id: uuid(), version_id: made.versionId, author_id: env().userId, side: m.side === 'left' ? 'left' : 'right', type: 'text', body: m.kind === 'date' ? dateMark(m.text.trim()) : m.text.trim(), created_at: at, edited_at: null, updated_at: at },
      };
    });
  await run([...made.ops, ...ops]);
  return { error: null, id: made.noteId };
}

/**
 * A gathering note from a search: called after the word, in the home folder, and it
 * shows every message with that word. Opening the same word again finds the same note.
 */
export async function makeGatheringNote(term: string): Promise<{ error: string | null; id: string | null }> {
  const q = term.trim();
  if (!q) return { error: 'Type a word to gather.', id: null };
  const { folders, notes } = await own();
  const existing = notes.find((n) => n.search_query?.toLowerCase() === q.toLowerCase());
  if (existing) return { error: null, id: existing.id };
  const prefs = (await db.settings.get(env().userId))?.prefs as { autoOpenFolderId?: string | null } | undefined;
  const home = folders.find((f) => f.id === prefs?.autoOpenFolderId) ?? folders.find((f) => f.is_main && f.owner_id === env().userId) ?? folders.find((f) => f.is_main);
  if (!home) return { error: 'Your notes are still loading. Try again in a moment.', id: null };
  // a note called the word; if that name is taken, "christmas 2", "christmas 3"…
  let title = q.slice(0, 60);
  for (let i = 2; noteTitleProblem(title, home.id, folders, notes); i++) title = `${q.slice(0, 55)} ${i}`;
  const made = newNoteOps(env(), home.id, title);
  for (const o of made.ops) if (o.t === 'notes' && o.op === 'insert') Object.assign(o.row, { search_query: q, search_hidden: [] });
  await run(made.ops);
  return { error: null, id: made.noteId };
}

/** Takes a message out of a gathering note (or puts it back); the message itself stays put. */
export async function setGathered(noteId: string, entryId: string, show: boolean) {
  const n = await db.notes.get(noteId);
  if (!n) return;
  const hidden = new Set(n.search_hidden ?? []);
  if (show) hidden.delete(entryId);
  else hidden.add(entryId);
  await run([{ t: 'notes', op: 'update', row: { id: noteId, search_hidden: [...hidden] } }]);
}

/** Stops gathering (the note keeps what was typed in it). */
export async function stopGathering(noteId: string) {
  await run([{ t: 'notes', op: 'update', row: { id: noteId, search_query: null, search_hidden: [] } }]);
}

export async function createWhiteboard(folderId: string, title: string) {
  const { folders, notes } = await own();
  title = title.trim();
  const problem = noteTitleProblem(title, folderId, folders, notes);
  if (problem) return { error: problem + '.', id: null };
  const made = newWhiteboardOps(env().userId, folderId, title);
  await run(made.ops);
  return { error: null, id: made.noteId };
}

export async function saveWhiteboard(row: Parameters<typeof queueWhiteboardSave>[1]) {
  if ((await db.notes.get(row.note_id))?.locked) row = { ...row, ...(await sealBoard(vault, row)) };
  await queueWhiteboardSave(db, row);
  sync.kick(1500);
}

/** A picture added to a whiteboard: stored like any photo (counts against the uploader). */
export async function addWhiteboardImage(noteId: string, file: File) {
  const id = uuid();
  const type = mediaType(file.type, file.name) ?? 'image';
  const now = new Date().toISOString();
  await run([
    {
      t: 'media', op: 'insert',
      row: {
        id, entry_id: null, note_id: noteId, uploader_id: env().userId, type, mime: file.type || 'image/png', position: 0,
        original_name: originalName(file.name || 'drawing.png', file.type), display: {}, width: null, height: null, duration_ms: null,
        size_bytes: file.size, display_bytes: 0, placeholder: null, caption: null, lossless: true, status: 'pending', created_at: now, updated_at: now,
      },
    },
  ]);
  await media.addOriginal({ id, original_name: originalName(file.name || 'drawing.png', file.type) }, file);
  return id;
}

// ---------------------------------------------------------------------------
// Links tab

const sameName = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export async function createLinkFolder(name: string, parentId: string | null, color = '#5aa9e6') {
  name = name.trim();
  const problem = nameProblem(name);
  if (problem) return problem + '.';
  if ((await db.link_folders.toArray()).some((f) => sameName(f.name, name))) return `A link folder named "${name}" already exists.`;
  const now = new Date().toISOString();
  return run([{ t: 'link_folders', op: 'insert', row: { id: uuid(), user_id: env().userId, parent_id: parentId, name, color, created_at: now, updated_at: now } }]);
}

export async function updateLinkFolder(id: string, patch: { name?: string; parent_id?: string | null; color?: string }) {
  if (patch.name !== undefined) {
    patch.name = patch.name.trim();
    const problem = nameProblem(patch.name);
    if (problem) return problem + '.';
    if ((await db.link_folders.toArray()).some((f) => f.id !== id && sameName(f.name, patch.name!))) return `A link folder named "${patch.name}" already exists.`;
  }
  if (patch.parent_id !== undefined) {
    const all = await db.link_folders.toArray();
    for (let cur = patch.parent_id; cur; cur = all.find((f) => f.id === cur)?.parent_id ?? null) {
      if (cur === id) return "A folder can't go inside itself.";
    }
  }
  return run([{ t: 'link_folders', op: 'update', row: { id, ...patch } }]);
}

export async function deleteLinkFolder(id: string) {
  return run([{ t: 'link_folders', op: 'delete', id }]);
}

export function normalizeUrl(raw: string): string | null {
  let u = raw.trim();
  if (!u) return null;
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
  try {
    const url = new URL(u);
    return url.hostname.includes('.') ? url.href : null;
  } catch {
    return null;
  }
}

export async function saveLink(l: { id?: string; title: string; url: string; link_folder_id: string | null; view_mode?: 'auto' | 'embed' | 'browser' }) {
  const url = normalizeUrl(l.url);
  if (!url) return "That doesn't look like a web address.";
  const title = l.title.trim() || new URL(url).hostname.replace(/^www\./, '');
  const now = new Date().toISOString();
  if (l.id) return run([{ t: 'saved_links', op: 'update', row: { id: l.id, title, url, link_folder_id: l.link_folder_id, view_mode: l.view_mode ?? 'auto' } }]);
  return run([
    {
      t: 'saved_links', op: 'insert',
      row: { id: uuid(), user_id: env().userId, link_folder_id: l.link_folder_id, title, url, icon: null, view_mode: l.view_mode ?? 'auto', created_at: now, updated_at: now },
    },
  ]);
}

export async function deleteLink(id: string) {
  return run([{ t: 'saved_links', op: 'delete', id }]);
}

/** Puts a link into a note as a link bubble (in the note's current version). */
export async function shareLinkToNote(link: { title: string; url: string }, noteId: string) {
  const v = await localLookup(db, env().userId).currentVersion(noteId);
  if (!v) return 'That note has no version yet.';
  const now = new Date().toISOString();
  return run([
    {
      t: 'entries', op: 'insert',
      row: { id: uuid(), version_id: v.id, author_id: env().userId, side: 'right', type: 'link', body: JSON.stringify({ url: link.url, title: link.title }), created_at: now, edited_at: null, updated_at: now },
    },
  ]);
}

/** A whiteboard as a PNG (loads the drawing tool only when there's a whiteboard to export). */
async function drawWhiteboard(noteId: string): Promise<Blob | null> {
  let wb = await db.whiteboards.get(noteId);
  if (wb && (await db.notes.get(noteId))?.locked) {
    if (!vault.isOpen) return null;
    wb = await openBoard(vault, wb);
  }
  const elements = ((wb?.scene_json.elements ?? []) as { isDeleted?: boolean }[]).filter((e) => !e.isDeleted);
  if (!wb || elements.length === 0) return null;
  const { exportToBlob } = await import('@excalidraw/excalidraw');
  const files: Record<string, unknown> = {};
  for (const [fileId, mediaId] of Object.entries(wb.scene_json.files ?? {})) {
    const m = await db.media.get(mediaId);
    const blob = m && (await media.originalBlob(m).catch(() => null));
    if (!blob) continue;
    const dataURL = await new Promise<string>((res) => {
      const fr = new FileReader();
      fr.onload = () => res(String(fr.result));
      fr.readAsDataURL(blob);
    });
    files[fileId] = { id: fileId, mimeType: blob.type, dataURL, created: Date.now() };
  }
  return exportToBlob({ elements: elements as any, appState: { ...(wb.scene_json.appState ?? {}), exportBackground: true } as any, files: files as any, mimeType: 'image/png' });
}

/** Export a note, a folder or everything as a zip (shows progress as toasts). */
export async function exportZip(scope: ExportScope) {
  const plan = await planExport(db, scope, vault);
  if (plan.mediaCount) toast(`Preparing export… 0 of ${plan.mediaCount} photos and videos`);
  let last = 0;
  const r = await writeExport(
    plan,
    (m) => media.originalBlob(m),
    (p) => {
      if (Date.now() - last > 800) {
        last = Date.now();
        toast(`Preparing export… ${p.done} of ${p.total} photos and videos`);
      }
    },
    drawWhiteboard,
  );
  if (!r.saved) return;
  if (scope.kind === 'all') {
    try {
      localStorage.setItem('lastBackupAt', new Date().toISOString());
    } catch {
      /* private mode */
    }
  }
  toast(r.failed.length ? `Exported, but ${r.failed.length} file(s) couldn't be downloaded (listed in MISSING.txt).` : 'Export saved.');
}
