import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { LocalDb } from '../src/lib/db';
import { applyOps } from '../src/lib/localOps';
import { localLookup } from '../src/lib/lookup';
import { planUndo, undoRecordFor, undoReply, type UndoRecord } from '../src/lib/undo';
import { planMessage, type Ctx } from '../src/shared/resolver';

const U = 'user';
let n = 0;
const env = { userId: U, now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, ++n)).toISOString(), newId: () => `id${++n}` };
const now = '2026-01-01T00:00:00.000Z';
let d: LocalDb;
const home: Ctx = { mode: 'home', folderId: 'main', side: 'right' };

async function send(text: string, ctx: Ctx = home): Promise<UndoRecord | null> {
  const plan = await planMessage(text, ctx, localLookup(d, U), env);
  expect(plan.ok).toBe(true);
  const inverse = await applyOps(d, plan.ops);
  return undoRecordFor(`m${++n}`, plan.ops, inverse, 'home');
}
async function undo(rec: UndoRecord | null) {
  const p = await planUndo(d, rec!);
  await applyOps(d, p.ops);
  return p;
}
const folderNamed = async (name: string) => (await d.folders.toArray()).find((f) => f.name === name);
const noteTitled = async (t: string) => (await d.notes.toArray()).find((x) => x.title === t);
const bodies = async () => (await d.entries.toArray()).map((e) => e.body).sort();

beforeEach(async () => {
  d = new LocalDb(`undo-${Math.random()}`);
  await d.folders.put({ id: 'main', owner_id: U, parent_folder_id: null, name: 'main', color: '#000', avatar: null, pinned: false, is_shared: false, is_main: true, created_at: now, updated_at: now });
  await d.notes.put({ id: 'mc', folder_id: 'main', author_id: U, type: 'chat', title: null, is_central: true, pinned: false, created_at: now, updated_at: now });
  await d.note_versions.put({ id: 'mv', note_id: 'mc', version_number: 1, label: null, is_current: true, created_at: now, updated_at: now });
});

describe('undo', () => {
  it('removes a plain message', async () => {
    const r = await send('hello there');
    expect(await bodies()).toEqual(['hello there']);
    const p = await undo(r);
    expect(p.kept).toEqual([]);
    expect(await bodies()).toEqual([]);
  });

  it('removes a folder it created, with its central note and the bubble', async () => {
    const r = await send('#trip\npack bags');
    expect(await folderNamed('trip')).toBeTruthy();
    await undo(r);
    expect(await folderNamed('trip')).toBeUndefined();
    expect(await d.notes.count()).toBe(1);
    expect(await bodies()).toEqual([]);
  });

  it('keeps a note it created that has new content since, but removes its own bubble', async () => {
    const r = await send('*plan\nfirst idea');
    await send('plan\nsecond idea');
    const p = await undo(r);
    expect(p.kept).toEqual(['note "plan"']);
    expect(await noteTitled('plan')).toBeTruthy();
    expect(await bodies()).toEqual(['second idea']);
    expect(undoReply(p.kept)).toBe('Undone. Kept note "plan" because it has new content.');
  });

  it('keeps a folder that gained a note', async () => {
    const r = await send('#trip');
    await send('trip *packing');
    const p = await undo(r);
    expect(p.kept).toEqual(['folder "trip"']);
    expect(await folderNamed('trip')).toBeTruthy();
  });

  it('puts back a merged bubble and removes only the added list items', async () => {
    await send('#work');
    await send('work *plan');
    const plan = await noteTitled('plan');
    const ctx: Ctx = { mode: 'note', folderId: (await folderNamed('work'))!.id, noteId: plan!.id, side: 'right' };
    await send('start', ctx);
    const merge = await send('+ more', ctx);
    expect(await bodies()).toEqual(['start\nmore']);
    await undo(merge);
    expect(await bodies()).toEqual(['start']);

    await send('Shopping\n- milk', ctx);
    const add = await send('shopping\n- eggs\n- jam', ctx);
    await undo(add);
    expect((await d.entry_items.toArray()).map((i) => i.text)).toEqual(['milk']);
  });

  it('undoes a new version and makes the old one current again', async () => {
    await send('*plan\nfirst');
    const r = await send('~plan\nsecond');
    expect(await d.note_versions.count()).toBe(3);
    await undo(r);
    const vs = (await d.note_versions.toArray()).filter((v) => v.note_id !== 'mc');
    expect(vs.map((v) => [v.version_number, v.is_current])).toEqual([[1, true]]);
    expect(await bodies()).toEqual(['first']);
  });

  it('keeps a new version that gained bubbles since', async () => {
    await send('*plan\nfirst');
    const r = await send('~plan');
    await send('plan\nlater');
    const p = await undo(r);
    expect(p.kept).toEqual(['the new version of "plan"']);
    const vs = (await d.note_versions.toArray()).filter((v) => v.note_id !== 'mc');
    expect(vs.filter((v) => v.is_current)).toHaveLength(1);
    expect(vs).toHaveLength(2);
  });

  it('commands with nothing to change leave no record', async () => {
    const plan = await planMessage('pin taxes', home, localLookup(d, U), env);
    expect(undoRecordFor('x', plan.ops, [], 'home')).toBeNull();
  });
});
