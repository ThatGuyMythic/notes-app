// New version (blank or a copy of the version on screen) and deleting a version.
// Builds plain row changes; the caller commits them.
import type { Media, Op } from '../shared/types';
import type { LocalDb } from './db';

export interface NewVersionPlan {
  ops: Op[];
  versionId: string;
  /** Copied media rows: the new row id and the row its files are copied from. */
  mediaCopies: { id: string; from: string }[];
}

export async function newVersionOps(
  d: LocalDb,
  noteId: string,
  opts: { copyFrom?: string | null; userId: string; newId?: () => string; now?: string },
): Promise<NewVersionPlan | string> {
  const newId = opts.newId ?? (() => crypto.randomUUID());
  const now = opts.now ?? new Date().toISOString();
  const note = await d.notes.get(noteId);
  if (!note) return 'Note not found.';
  if (note.is_central) return "The central note doesn't have versions.";
  if (note.type !== 'chat') return "Whiteboards don't have versions.";
  const vs = await d.note_versions.where('note_id').equals(noteId).toArray();
  const cur = vs.find((v) => v.is_current);
  const versionId = newId();
  const ops: Op[] = [];
  // only one version may be current: clear the old flag first
  if (cur) ops.push({ t: 'note_versions', op: 'update', row: { id: cur.id, is_current: false } });
  ops.push({
    t: 'note_versions',
    op: 'insert',
    row: {
      id: versionId, note_id: noteId, version_number: Math.max(0, ...vs.map((v) => v.version_number)) + 1,
      label: null, is_current: true, created_at: now, updated_at: now,
    },
  });
  const mediaCopies: NewVersionPlan['mediaCopies'] = [];
  if (opts.copyFrom) {
    const entries = await d.entries.where('version_id').equals(opts.copyFrom).toArray();
    const items = await d.entry_items.where('entry_id').anyOf(entries.map((e) => e.id)).toArray();
    const media = await d.media.where('entry_id').anyOf(entries.map((e) => e.id)).toArray();
    for (const e of entries.sort((a, b) => a.created_at.localeCompare(b.created_at))) {
      const eid = newId();
      // keep the original times so the copy reads in the same order
      ops.push({ t: 'entries', op: 'insert', row: { ...e, id: eid, version_id: versionId, author_id: opts.userId, updated_at: now } as unknown as Record<string, unknown> });
      for (const i of items.filter((x) => x.entry_id === e.id)) {
        ops.push({ t: 'entry_items', op: 'insert', row: { ...i, id: newId(), entry_id: eid, updated_at: now } as unknown as Record<string, unknown> });
      }
      for (const m of media.filter((x) => x.entry_id === e.id)) {
        const mid = newId();
        const row: Media = { ...m, id: mid, entry_id: eid, uploader_id: opts.userId, status: 'pending', updated_at: now };
        ops.push({ t: 'media', op: 'insert', row: row as unknown as Record<string, unknown> });
        mediaCopies.push({ id: mid, from: m.id });
      }
    }
  }
  return { ops, versionId, mediaCopies };
}

/** Delete one version. The newest remaining version becomes current if this one was. */
export async function deleteVersionOps(d: LocalDb, versionId: string): Promise<Op[] | string> {
  const v = await d.note_versions.get(versionId);
  if (!v) return 'Version not found.';
  const vs = await d.note_versions.where('note_id').equals(v.note_id).toArray();
  if (vs.length <= 1) return 'This is the only version. Delete the note instead.';
  const ops: Op[] = [{ t: 'note_versions', op: 'delete', id: versionId }];
  if (v.is_current) {
    const next = vs.filter((x) => x.id !== versionId).sort((a, b) => b.version_number - a.version_number)[0];
    ops.push({ t: 'note_versions', op: 'update', row: { id: next.id, is_current: true } });
  }
  return ops;
}
