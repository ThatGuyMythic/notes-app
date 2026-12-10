// App-level wiring: the signed-in user, the sync engine, sending messages,
// and the actions behind the hold menus.
import { backend } from '../services/backend';
import { folderNameProblem, noteTitleProblem, wouldCycle } from '../shared/naming';
import { newFolderOps, newNoteOps, planMessage, type Ctx, type Env } from '../shared/resolver';
import type { Entry, MediaDraft, Op, Prefs, Side } from '../shared/types';
import { clearLocal, db, getMeta, setMeta } from './db';
import { localLookup } from './lookup';
import { commit, SyncEngine } from './sync';
import { MediaEngine } from './media/engine';
import { mediaType, originalName } from './media/plan';

export const sync = new SyncEngine(db, backend);
export const media = new MediaEngine(db, sync);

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
  sync.kick(0);
  media.kick(1000);
}

export async function endSession() {
  userId = null;
  await clearLocal();
}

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

export async function sendMessage(text: string, ctx: Ctx, view: View, files: File[] = []) {
  const e = env();
  const drafts: (MediaDraft & { file: File })[] = [];
  for (const file of files) {
    const type = mediaType(file.type, file.name);
    if (!type) continue;
    drafts.push({ id: uuid(), type, mime: file.type || (type === 'image' ? 'image/jpeg' : 'video/mp4'), original_name: originalName(file.name, file.type), size_bytes: file.size, file });
  }
  const plan = await planMessage(text, ctx, localLookup(db, e.userId), e, drafts.map(({ file: _f, ...d }) => d));
  if (!plan.ok && !plan.reply) return plan; // empty message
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
  if (plan.ops.length) {
    await commit(db, plan.ops, msgId, replyId);
    sync.kick();
    if (plan.ok) for (const d of drafts) await media.addOriginal(d, d.file);
  }
  return plan;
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
  if (f.is_main) return "The main folder can't be renamed.";
  name = name.trim();
  if (name === f.name) return null;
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

export async function deleteNote(id: string) {
  const n = await db.notes.get(id);
  if (!n) return 'Note not found.';
  if (n.is_central) return "The central note can't be deleted.";
  const r = await run([{ t: 'notes', op: 'delete', id }]);
  media.markDirty();
  return r;
}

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
  const current = (await db.entry_items.where('entry_id').equals(entry.id).toArray()).sort((a, b) => a.position - b.position);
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
