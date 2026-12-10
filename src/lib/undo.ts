// 60-second undo. Every message that changes something leaves a record of what
// it created (and how to put back anything it edited). Undo removes those rows
// again, except a note or folder the message created that has since gained
// other content: that one is kept, and the reply says so.
import type { Op, WritableTable } from '../shared/types';
import type { LocalDb } from './db';

export const UNDO_WINDOW_MS = 60_000;

export interface UndoRecord {
  msgId: string;
  at: number;
  thread: string;
  replyId?: number;
  created: { t: WritableTable; id: string }[];
  /** Ops that put back rows the message edited (e.g. a merge). */
  restore: Op[];
  used?: boolean;
}

/** What a message created, from its ops; what it edited, from the inverse ops. */
export function undoRecordFor(msgId: string, ops: Op[], inverse: Op[], thread: string, replyId?: number): UndoRecord | null {
  const created = ops
    .filter((o): o is Extract<Op, { op: 'insert' }> => o.op === 'insert' && o.t !== 'settings')
    .map((o) => ({ t: o.t, id: String(o.row.id) }));
  const restore = inverse.filter((o) => o.op === 'update');
  if (created.length === 0 && restore.length === 0) return null;
  return { msgId, at: Date.now(), thread, replyId, created, restore };
}

async function versionIds(d: LocalDb, noteIds: string[]) {
  return (await d.note_versions.where('note_id').anyOf(noteIds).toArray()).map((v) => v.id);
}

/** Does this note hold anything the message didn't create? */
async function noteGained(d: LocalDb, noteId: string, created: Set<string>) {
  const versions = await d.note_versions.where('note_id').equals(noteId).toArray();
  if (versions.some((v) => !created.has(v.id))) return true;
  const entries = await d.entries.where('version_id').anyOf(versions.map((v) => v.id)).toArray();
  return entries.some((e) => !created.has(e.id));
}

/** Does this folder (or anything inside it) hold anything the message didn't create? */
async function folderGained(d: LocalDb, folderId: string, created: Set<string>) {
  const subtree = [folderId];
  for (let i = 0; i < subtree.length; i++) {
    const kids = await d.folders.where('parent_folder_id').equals(subtree[i]).toArray();
    for (const k of kids) {
      if (!created.has(k.id)) return true;
      subtree.push(k.id);
    }
  }
  const notes = await d.notes.where('folder_id').anyOf(subtree).toArray();
  if (notes.some((n) => !created.has(n.id))) return true;
  const vids = await versionIds(d, notes.map((n) => n.id));
  const entries = await d.entries.where('version_id').anyOf(vids).toArray();
  return entries.some((e) => !created.has(e.id));
}

export interface UndoPlan {
  ops: Op[];
  kept: string[];
}

export async function planUndo(d: LocalDb, rec: UndoRecord): Promise<UndoPlan> {
  const created = new Set(rec.created.map((c) => c.id));
  const ids = (t: WritableTable) => rec.created.filter((c) => c.t === t).map((c) => c.id);
  const kept: string[] = [];
  const keepFolders = new Set<string>();
  const keepNotes = new Set<string>();

  for (const id of ids('folders')) {
    const f = await d.folders.get(id);
    if (f && (await folderGained(d, id, created))) {
      keepFolders.add(id);
      kept.push(`folder "${f.name}"`);
    }
  }
  for (const id of ids('notes')) {
    const n = await d.notes.get(id);
    if (!n || n.is_central) continue; // central notes go with their folder
    if (await noteGained(d, id, created)) {
      keepNotes.add(id);
      kept.push(`note "${n.title}"`);
    }
  }

  // a version made by "~title" is undone too, unless it has gained other bubbles
  const keepVersions = new Set<string>();
  for (const id of ids('note_versions')) {
    const v = await d.note_versions.get(id);
    if (!v || ids('notes').includes(v.note_id)) continue;
    const entries = await d.entries.where('version_id').equals(id).toArray();
    if (entries.some((e) => !created.has(e.id))) {
      keepVersions.add(id);
      const n = await d.notes.get(v.note_id);
      kept.push(`the new version of "${n?.title ?? 'the note'}"`);
    }
  }

  const ops: Op[] = [];
  const del = async (t: WritableTable, id: string) => {
    if (await (d as any)[t].get(id)) ops.push({ t, op: 'delete', id });
  };
  // parents first: their children go with them (a later delete of a gone row does nothing)
  for (const id of ids('folders')) if (!keepFolders.has(id)) await del('folders', id);
  for (const id of ids('notes')) {
    const n = await d.notes.get(id);
    if (n && !n.is_central && !keepNotes.has(id)) await del('notes', id);
  }
  for (const id of ids('note_versions')) {
    const v = await d.note_versions.get(id);
    if (v && !keepVersions.has(id) && !ids('notes').includes(v.note_id)) await del('note_versions', id);
  }
  for (const id of ids('entries')) await del('entries', id);
  for (const id of ids('entry_items')) await del('entry_items', id);
  for (const id of ids('media')) await del('media', id);
  for (const id of ids('note_dates')) await del('note_dates', id);
  // put back edits, if the edited row still exists
  for (const op of rec.restore) {
    if (keepVersions.size && op.t === 'note_versions') continue;
    if (op.op === 'update' && (await (d as any)[op.t].get(op.row[op.t === 'settings' ? 'user_id' : 'id']))) ops.push(op);
  }
  return { ops, kept };
}

/** The newest undoable record (unused, within the window). */
export async function latestUndoable(d: LocalDb, now = Date.now()) {
  const recent = await d.undo_log.where('at').above(now - UNDO_WINDOW_MS).toArray();
  return recent.filter((r) => !r.used).sort((a, b) => b.at - a.at)[0];
}

export function undoReply(kept: string[]) {
  if (kept.length === 0) return 'Undone.';
  return `Undone. Kept ${kept.join(' and ')} because ${kept.length === 1 ? 'it has' : 'they have'} new content.`;
}
