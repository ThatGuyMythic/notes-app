// Applies change ops to the local database and works out how to reverse them.
import type { Table } from 'dexie';
import { keyOf, type Op, type WritableTable } from '../shared/types';
import { DATA_TABLES, type LocalDb } from './db';

type Row = Record<string, any>;
type Found = { t: WritableTable | 'folder_members'; row: Row };

function table(d: LocalDb, t: string): Table<Row, any> {
  return (d as any)[t];
}

/** The row plus everything that goes away with it, parents first. */
export async function collectCascade(d: LocalDb, t: string, id: string): Promise<Found[]> {
  const out: Found[] = [];
  const row = await table(d, t).get(id);
  if (!row) return out;
  out.push({ t: t as WritableTable, row });
  if (t === 'folders') {
    for (const m of await d.folder_members.where('folder_id').equals(id).toArray()) out.push({ t: 'folder_members', row: m });
    for (const n of await d.notes.where('folder_id').equals(id).toArray()) out.push(...(await collectCascade(d, 'notes', n.id)));
    for (const f of await d.folders.where('parent_folder_id').equals(id).toArray()) out.push(...(await collectCascade(d, 'folders', f.id)));
  } else if (t === 'notes') {
    for (const v of await d.note_versions.where('note_id').equals(id).toArray()) out.push(...(await collectCascade(d, 'note_versions', v.id)));
    for (const m of await d.media.where('note_id').equals(id).toArray()) out.push({ t: 'media', row: m });
    const wb = await d.whiteboards.get(id);
    if (wb) out.push({ t: 'whiteboards', row: wb });
  } else if (t === 'link_folders') {
    for (const l of await d.saved_links.where('link_folder_id').equals(id).toArray()) out.push({ t: 'saved_links', row: l });
    for (const f of await d.link_folders.where('parent_id').equals(id).toArray()) out.push(...(await collectCascade(d, 'link_folders', f.id)));
  } else if (t === 'note_versions') {
    for (const e of await d.entries.where('version_id').equals(id).toArray()) out.push(...(await collectCascade(d, 'entries', e.id)));
    for (const x of await d.note_dates.where('version_id').equals(id).toArray()) if (!x.entry_id) out.push({ t: 'note_dates', row: x });
  } else if (t === 'entries') {
    for (const x of await d.note_dates.where('entry_id').equals(id).toArray()) out.push({ t: 'note_dates', row: x });
    for (const i of await d.entry_items.where('entry_id').equals(id).toArray()) out.push({ t: 'entry_items', row: i });
    for (const m of await d.media.where('entry_id').equals(id).toArray()) out.push({ t: 'media', row: m });
  }
  return out;
}

async function removeFound(d: LocalDb, found: Found[]) {
  for (const f of [...found].reverse()) {
    if (f.t === 'folder_members') await d.folder_members.delete([f.row.folder_id, f.row.user_id]);
    else await table(d, f.t).delete(f.row[keyOf(f.t)]);
  }
}

/** Fields starting with "_" are hints for the server (like _base_body), not columns. */
function serverOnly(row: Row): Row {
  if (!Object.keys(row).some((k) => k.startsWith('_'))) return row;
  return Object.fromEntries(Object.entries(row).filter(([k]) => !k.startsWith('_')));
}

/** Deletes a row and its children locally (used for server-side deletions too). */
export async function deleteCascade(d: LocalDb, t: string, id: string) {
  await removeFound(d, await collectCascade(d, t, id));
}

/**
 * Applies ops in one local transaction. Returns ops that reverse them,
 * already in the order they should be applied.
 */
export async function applyOps(d: LocalDb, ops: Op[]): Promise<Op[]> {
  const tables = DATA_TABLES.map((t) => table(d, t));
  return d.transaction('rw', tables, async () => {
    const inverse: Op[] = [];
    for (const op of ops) {
      const tbl = table(d, op.t);
      const key = keyOf(op.t);
      if (op.op === 'insert') {
        const now = new Date().toISOString();
        await tbl.put({ updated_at: now, ...serverOnly(op.row) });
        inverse.unshift({ t: op.t, op: 'delete', id: op.row[key] as string });
      } else if (op.op === 'update') {
        const id = op.row[key] as string;
        const before = await tbl.get(id);
        if (!before) continue;
        const undo: Row = { [key]: id };
        const row = serverOnly(op.row);
        for (const k of Object.keys(row)) undo[k] = before[k] ?? null;
        await tbl.put({ ...before, ...row, updated_at: new Date().toISOString() });
        inverse.unshift({ t: op.t, op: 'update', row: undo });
      } else {
        const found = await collectCascade(d, op.t, op.id);
        await removeFound(d, found);
        // re-insert parents first
        const back: Op[] = found
          .filter((f) => f.t !== 'folder_members')
          .map((f) => ({ t: f.t as WritableTable, op: 'insert', row: f.row }));
        inverse.unshift(...back);
        const members = found.filter((f) => f.t === 'folder_members');
        if (members.length) {
          // members are local copies of server rows; put them straight back on rollback
          inverse.unshift({ t: 'folders', op: 'update', row: { id: op.id, __members: members.map((m) => m.row) } as any });
        }
      }
    }
    return inverse;
  });
}

/** Applies inverse ops (local only, never sent). Handles the members marker. */
export async function applyInverse(d: LocalDb, inverse: Op[]) {
  const plain: Op[] = [];
  const members: Row[] = [];
  for (const op of inverse) {
    if (op.op === 'update' && op.t === 'folders' && '__members' in op.row) members.push(...(op.row.__members as Row[]));
    else plain.push(op);
  }
  await applyOps(d, plain);
  if (members.length) await d.folder_members.bulkPut(members as any);
}
