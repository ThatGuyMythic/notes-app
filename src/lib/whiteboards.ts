// Whiteboards: a note of type "whiteboard" plus its Excalidraw drawing.
// Saving is debounced by the editor; consecutive saves of the same board that
// haven't been sent yet are merged into one queued change.
import { noteTitleProblem } from '../shared/naming';
import type { Op, Whiteboard } from '../shared/types';
import type { LocalDb } from './db';
import { applyOps } from './localOps';
import { DATA_TABLES } from './db';

export function newWhiteboardOps(userId: string, folderId: string, title: string, newId = () => crypto.randomUUID()) {
  const now = new Date().toISOString();
  const noteId = newId();
  const ops: Op[] = [
    {
      t: 'notes', op: 'insert',
      row: { id: noteId, folder_id: folderId, author_id: userId, type: 'whiteboard', title, is_central: false, pinned: false, created_at: now, updated_at: now },
    },
    { t: 'whiteboards', op: 'insert', row: { note_id: noteId, scene_json: { elements: [], appState: {}, files: {} }, preview_image: null, search_text: '', created_at: now, updated_at: now } },
  ];
  return { ops, noteId };
}

export { noteTitleProblem };

/** Text inside a drawing (text boxes, labels), for search. */
export function sceneText(elements: unknown[] | undefined) {
  return (elements ?? [])
    .filter((e): e is { type: string; text: string; isDeleted?: boolean } => !!e && (e as { type?: string }).type === 'text' && !(e as { isDeleted?: boolean }).isDeleted)
    .map((e) => e.text)
    .join('\n')
    .slice(0, 20000);
}

/**
 * Saves a board locally and queues it. If the newest queued change is an earlier,
 * still-unsent save of the same board (and not the one being sent right now), it's replaced.
 */
export async function queueWhiteboardSave(d: LocalDb, row: Pick<Whiteboard, 'note_id' | 'scene_json' | 'preview_image' | 'search_text'>) {
  const op: Op = { t: 'whiteboards', op: 'update', row: { ...row } };
  const tables = [...DATA_TABLES.map((t) => (d as any)[t]), d.outbox];
  await d.transaction('rw', tables, async () => {
    const before = await d.whiteboards.get(row.note_id);
    if (!before) return;
    await applyOps(d, [op]);
    const tag = `wb:${row.note_id}`;
    const last = await d.outbox.orderBy('seq').last();
    const first = await d.outbox.orderBy('seq').first();
    if (last && last.msgId.startsWith(tag) && first && last.seq !== first.seq) {
      await d.outbox.update(last.seq!, { ops: [op] });
      return;
    }
    const inverse: Op[] = [{ t: 'whiteboards', op: 'update', row: { note_id: before.note_id, scene_json: before.scene_json, preview_image: before.preview_image, search_text: before.search_text } }];
    await d.outbox.add({ msgId: `${tag}:${Date.now()}`, ops: [op], inverse, createdAt: new Date().toISOString(), attempts: 0 });
  });
}
