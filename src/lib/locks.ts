// Locked notes and folders on the device.
//
// What's inside a locked note is sealed (encrypted with the vault's key) before it's written
// anywhere: to this device's storage or the server. `sealOps` does that for every change on its
// way in, so the rest of the app can work with plain text while the vault is open.
import type { Op } from '../shared/types';
import type { LocalDb } from './db';
import { isSealed, LockedError, type Vault } from './vault';

type Row = Record<string, any>;


/** What's known about notes/folders/versions/entries, from this batch first, then storage. */
class Lookup {
  notes = new Map<string, Row>();
  folders = new Map<string, Row>();
  versions = new Map<string, Row>();
  entries = new Map<string, Row>();
  constructor(private d: LocalDb) {}

  private async get(t: 'notes' | 'folders' | 'note_versions' | 'entries', id: string | null | undefined): Promise<Row | undefined> {
    if (!id) return undefined;
    const m = t === 'notes' ? this.notes : t === 'folders' ? this.folders : t === 'note_versions' ? this.versions : this.entries;
    if (m.has(id)) return m.get(id);
    const row = await (this.d as any)[t].get(id);
    if (row) m.set(id, { ...row });
    return row;
  }
  note = (id: string | null | undefined) => this.get('notes', id);
  folder = (id: string | null | undefined) => this.get('folders', id);
  async noteOfVersion(vid: string | null | undefined) {
    return this.note((await this.get('note_versions', vid))?.note_id);
  }
  async noteOfEntry(eid: string | null | undefined) {
    return this.noteOfVersion((await this.get('entries', eid))?.version_id);
  }
  /** Keeps track of what this batch changes, as it goes. */
  see(op: Op) {
    if (op.op === 'delete') return;
    const m = { notes: this.notes, folders: this.folders, note_versions: this.versions, entries: this.entries }[op.t as string];
    if (!m) return;
    const id = op.row.id as string;
    m.set(id, { ...(m.get(id) ?? {}), ...op.row });
  }
}

/**
 * Seals text going into locked notes (and marks new notes/folders made inside locked folders
 * as locked). Throws LockedError when something would need sealing while the vault is shut.
 */
export async function sealOps(d: LocalDb, vault: Vault, ops: Op[]): Promise<Op[]> {
  const look = new Lookup(d);
  const out: Op[] = [];
  for (const op0 of ops) {
    let op = op0;
    if (op.op !== 'delete') {
      const row: Row = { ...op.row };
      if (op.t === 'folders' && op.op === 'insert' && !row.locked && (await look.folder(row.parent_folder_id))?.locked) row.locked = true;
      if (op.t === 'notes' && op.op === 'insert' && !row.locked && (await look.folder(row.folder_id))?.locked) row.locked = true;
      if (op.t === 'notes' && op.op === 'update' && 'folder_id' in row && !(await look.note(row.id))?.locked && (await look.folder(row.folder_id))?.locked) {
        throw new Error('Lock the note before moving it into a locked folder.');
      }
      if (op.t === 'entries' && typeof row.body === 'string' && !isSealed(row.body) && row.body !== '') {
        const version = row.version_id ?? (await look.entries.get(row.id))?.version_id ?? (await d.entries.get(row.id))?.version_id;
        if ((await look.noteOfVersion(version))?.locked) row.body = await vault.seal(row.body);
      }
      if (op.t === 'entry_items' && typeof row.text === 'string' && !isSealed(row.text) && row.text !== '') {
        const entry = row.entry_id ?? (await d.entry_items.get(row.id))?.entry_id;
        if ((await look.noteOfEntry(entry))?.locked) row.text = await vault.seal(row.text);
      }
      if (op.t === 'media') {
        // a photo or video in a locked note: its files are encrypted before upload
        let sealedMedia = !!row.sealed;
        if (op.op === 'insert') {
          const note = row.note_id ? await look.note(row.note_id) : await look.noteOfEntry(row.entry_id);
          if (note?.locked) {
            if (!vault.isOpen) throw new LockedError();
            sealedMedia = row.sealed = true;
          }
        } else sealedMedia ||= !!(await d.media.get(row.id))?.sealed;
        if (sealedMedia) {
          if (typeof row.caption === 'string' && row.caption !== '' && !isSealed(row.caption)) row.caption = await vault.seal(row.caption);
          if ('placeholder' in row) row.placeholder = null;
        }
      }
      if (op.t === 'whiteboards' && (await look.note(row.note_id))?.locked) Object.assign(row, await sealBoard(vault, row));
      op = { ...op, row } as Op;
    }
    look.see(op);
    out.push(op);
  }
  return out;
}

/** A whiteboard's drawing, sealed: the whole scene in one sealed string, no preview, no search text. */
export async function sealBoard(vault: Vault, row: Row): Promise<Row> {
  const out: Row = {};
  if ('scene_json' in row && !(row.scene_json && typeof row.scene_json.sealed === 'string')) out.scene_json = { sealed: await vault.seal(JSON.stringify(row.scene_json ?? {})) };
  if ('preview_image' in row && row.preview_image && !isSealed(row.preview_image)) out.preview_image = await vault.seal(row.preview_image);
  if ('search_text' in row) out.search_text = '';
  return out;
}

/** A whiteboard row as the editor wants it (opened). */
export async function openBoard<T extends Row>(vault: Vault, row: T): Promise<T> {
  const out: Row = { ...row };
  if (row.scene_json && typeof row.scene_json.sealed === 'string') out.scene_json = JSON.parse(await vault.open(row.scene_json.sealed));
  if (isSealed(row.preview_image)) out.preview_image = await vault.open(row.preview_image);
  return out as T;
}

// ---- locking and unlocking ------------------------------------------------------------

/** Everything inside a note, as change ops that seal it (or open it). */
async function contentOps(d: LocalDb, vault: Vault, noteId: string, seal: boolean): Promise<Op[]> {
  const note = await d.notes.get(noteId);
  if (!note) return [];
  const ops: Op[] = [];
  const conv = (t: string) => (seal ? vault.seal(t) : vault.open(t));
  const needs = (t: string | null | undefined) => typeof t === 'string' && t !== '' && isSealed(t) !== seal;
  if (note.type === 'whiteboard') {
    const wb = await d.whiteboards.get(noteId);
    if (wb) {
      const row: Row = seal ? { note_id: noteId, ...(await sealBoard(vault, wb)) } : { note_id: noteId, ...(await openBoard(vault, { scene_json: wb.scene_json, preview_image: wb.preview_image })), search_text: '' };
      if (!seal) {
        const { sceneText } = await import('./whiteboards');
        row.search_text = sceneText((row.scene_json as { elements?: unknown[] })?.elements);
      }
      ops.push({ t: 'whiteboards', op: 'update', row });
    }
  }
  const versions = await d.note_versions.where('note_id').equals(noteId).toArray();
  const entries = await d.entries.where('version_id').anyOf(versions.map((v) => v.id)).toArray();
  const items = await d.entry_items.where('entry_id').anyOf(entries.map((e) => e.id)).toArray();
  for (const e of entries) if (needs(e.body)) ops.push({ t: 'entries', op: 'update', row: { id: e.id, body: await conv(e.body) } });
  for (const i of items) if (needs(i.text)) ops.push({ t: 'entry_items', op: 'update', row: { id: i.id, text: await conv(i.text) } });
  return ops;
}

/** Photos or videos that aren't sealed (added before locking). */
async function hasMedia(d: LocalDb, noteIds: string[]) {
  const versions = await d.note_versions.where('note_id').anyOf(noteIds).toArray();
  const entries = await d.entries.where('version_id').anyOf(versions.map((v) => v.id)).toArray();
  const open = (m: { sealed?: boolean }) => !m.sealed;
  return (
    (await d.media.where('entry_id').anyOf(entries.map((e) => e.id)).filter(open).count()) > 0 ||
    (await d.media.where('note_id').anyOf(noteIds).filter(open).count()) > 0
  );
}

/** A folder and every folder inside it, parents before children. */
async function folderTree(d: LocalDb, folderId: string) {
  const all = await d.folders.toArray();
  const out = all.filter((f) => f.id === folderId);
  for (let i = 0; i < out.length; i++) out.push(...all.filter((f) => f.parent_folder_id === out[i].id));
  return out;
}

export async function lockNoteOps(d: LocalDb, vault: Vault, noteId: string): Promise<Op[] | string> {
  if (!vault.isOpen) throw new LockedError();
  const note = await d.notes.get(noteId);
  if (!note) return 'That note is gone.';
  if (note.locked) return 'It’s already locked.';
  const folder = await d.folders.get(note.folder_id);
  if (folder?.is_shared) return 'Notes in a shared folder can’t be locked.';
  if (await hasMedia(d, [noteId])) return 'Notes with photos or videos added before locking can’t be locked yet.';
  return [...(await contentOps(d, vault, noteId, true)), { t: 'notes', op: 'update', row: { id: noteId, locked: true } }];
}

export async function unlockNoteOps(d: LocalDb, vault: Vault, noteId: string): Promise<Op[] | string> {
  if (!vault.isOpen) throw new LockedError();
  const note = await d.notes.get(noteId);
  if (!note?.locked) return 'It isn’t locked.';
  if ((await d.folders.get(note.folder_id))?.locked) return 'It’s in a locked folder: take the lock off the folder instead.';
  return [{ t: 'notes', op: 'update', row: { id: noteId, locked: false } }, ...(await contentOps(d, vault, noteId, false))];
}

export async function lockFolderOps(d: LocalDb, vault: Vault, folderId: string): Promise<Op[] | string> {
  if (!vault.isOpen) throw new LockedError();
  const tree = await folderTree(d, folderId);
  const top = tree[0];
  if (!top) return 'That folder is gone.';
  if (top.is_main) return 'The main folder can’t be locked.';
  if (tree.some((f) => f.is_shared)) return 'Shared folders can’t be locked.';
  const notes = await d.notes.where('folder_id').anyOf(tree.map((f) => f.id)).toArray();
  if (await hasMedia(d, notes.map((n) => n.id))) return 'Something in this folder has photos or videos added before locking, and those can’t be locked yet.';
  const ops: Op[] = [];
  for (const n of notes) if (!n.locked) ops.push(...(await contentOps(d, vault, n.id, true)), { t: 'notes', op: 'update', row: { id: n.id, locked: true } });
  // children first: a folder locks once everything inside it is locked
  for (const f of [...tree].reverse()) if (!f.locked) ops.push({ t: 'folders', op: 'update', row: { id: f.id, locked: true } });
  return ops;
}

export async function unlockFolderOps(d: LocalDb, vault: Vault, folderId: string): Promise<Op[] | string> {
  if (!vault.isOpen) throw new LockedError();
  const tree = await folderTree(d, folderId);
  const top = tree[0];
  if (!top?.locked) return 'It isn’t locked.';
  if (top.parent_folder_id && (await d.folders.get(top.parent_folder_id))?.locked) return 'It’s inside a locked folder: take the lock off that one instead.';
  const notes = await d.notes.where('folder_id').anyOf(tree.map((f) => f.id)).toArray();
  // parents first, then the notes, then what's in them
  const ops: Op[] = tree.filter((f) => f.locked).map((f) => ({ t: 'folders', op: 'update', row: { id: f.id, locked: false } }) as Op);
  for (const n of notes) if (n.locked) ops.push({ t: 'notes', op: 'update', row: { id: n.id, locked: false } }, ...(await contentOps(d, vault, n.id, false)));
  return ops;
}

/** Whether a note (by id) is locked, for screens that need to know before drawing. */
export async function noteIsLocked(d: LocalDb, noteId: string | null | undefined) {
  return !!noteId && !!(await d.notes.get(noteId))?.locked;
}
