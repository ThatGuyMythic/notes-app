import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { LocalDb } from '../src/lib/db';
import { applyOps } from '../src/lib/localOps';
import { deleteVersionOps, newVersionOps } from '../src/lib/versions';

const now = '2026-01-01T00:00:00.000Z';
const base = { created_at: now, updated_at: now };
let d: LocalDb;
let n = 0;
const newId = () => `new${++n}`;

beforeEach(async () => {
  d = new LocalDb(`ver-${Math.random()}`);
  await d.folders.put({ id: 'f', owner_id: 'u', parent_folder_id: null, name: 'main', color: '#000', avatar: null, pinned: false, is_shared: false, is_main: true, ...base });
  await d.notes.bulkPut([
    { id: 'c', folder_id: 'f', author_id: 'u', type: 'chat', title: null, is_central: true, pinned: false, ...base },
    { id: 'p', folder_id: 'f', author_id: 'u', type: 'chat', title: 'plan', is_central: false, pinned: false, ...base },
  ]);
  await d.note_versions.put({ id: 'v1', note_id: 'p', version_number: 1, label: null, is_current: true, ...base });
  await d.entries.bulkPut([
    { id: 'e1', version_id: 'v1', author_id: 'u', side: 'right', type: 'checklist', body: 'Bag', edited_at: null, created_at: '2026-01-01T00:00:01.000Z', updated_at: now } as any,
    { id: 'e2', version_id: 'v1', author_id: 'u', side: 'left', type: 'media', body: '', edited_at: null, created_at: '2026-01-01T00:00:02.000Z', updated_at: now } as any,
  ]);
  await d.entry_items.put({ id: 'i1', entry_id: 'e1', text: 'socks', done: true, position: 0, ...base });
  await d.media.put({ id: 'm1', entry_id: 'e2', note_id: null, uploader_id: 'someone', type: 'image', mime: 'image/jpeg', position: 0, original_name: 'a.jpg', display: { rev: 0 }, width: 1, height: 1, duration_ms: null, size_bytes: 5, display_bytes: 0, placeholder: null, caption: 'hi', lossless: false, status: 'ready', ...base } as any);
});

const current = async () => (await d.note_versions.where('note_id').equals('p').toArray()).filter((v) => v.is_current).map((v) => v.id);

describe('note versions', () => {
  it('blank: a new empty current version', async () => {
    const plan = await newVersionOps(d, 'p', { userId: 'u', newId });
    if (typeof plan === 'string') throw new Error(plan);
    await applyOps(d, plan.ops);
    expect(await current()).toEqual([plan.versionId]);
    expect(await d.entries.where('version_id').equals(plan.versionId).count()).toBe(0);
    expect((await d.note_versions.get(plan.versionId))!.version_number).toBe(2);
  });

  it('copy: bubbles, list items and media rows are copied; media files are queued for copying', async () => {
    const plan = await newVersionOps(d, 'p', { userId: 'me', newId, copyFrom: 'v1' });
    if (typeof plan === 'string') throw new Error(plan);
    await applyOps(d, plan.ops);
    const es = await d.entries.where('version_id').equals(plan.versionId).sortBy('created_at');
    expect(es.map((e) => [e.type, e.body, e.side])).toEqual([['checklist', 'Bag', 'right'], ['media', '', 'left']]);
    expect((await d.entry_items.where('entry_id').equals(es[0].id).toArray()).map((i) => [i.text, i.done])).toEqual([['socks', true]]);
    const m = (await d.media.where('entry_id').equals(es[1].id).toArray())[0];
    expect(m).toMatchObject({ uploader_id: 'me', status: 'pending', caption: 'hi', original_name: 'a.jpg' });
    expect(plan.mediaCopies).toEqual([{ id: m.id, from: 'm1' }]);
    // the original version is untouched
    expect(await d.entries.where('version_id').equals('v1').count()).toBe(2);
  });

  it('delete: not the only version; the newest remaining becomes current', async () => {
    expect(await deleteVersionOps(d, 'v1')).toBe('This is the only version. Delete the note instead.');
    const plan = await newVersionOps(d, 'p', { userId: 'u', newId });
    if (typeof plan === 'string') throw new Error(plan);
    await applyOps(d, plan.ops);
    const ops = await deleteVersionOps(d, plan.versionId);
    if (typeof ops === 'string') throw new Error(ops);
    expect(ops.map((o) => `${o.t}:${o.op}`)).toEqual(['note_versions:delete', 'note_versions:update']);
    await applyOps(d, ops);
    expect(await current()).toEqual(['v1']);
  });

  it('central notes and whiteboards have no versions', async () => {
    expect(await newVersionOps(d, 'c', { userId: 'u' })).toContain('central');
  });
});
