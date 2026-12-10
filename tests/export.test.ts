import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { LocalDb } from '../src/lib/db';
import { noteMarkdown, planExport } from '../src/lib/export';

const now = '2026-01-01T10:00:00.000Z';
const base = { created_at: now, updated_at: now };

async function seed() {
  const d = new LocalDb(`exp-${Math.random()}`);
  await d.folders.bulkPut([
    { id: 'main', owner_id: 'u', parent_folder_id: null, name: 'main', color: '#000', avatar: null, pinned: false, is_shared: false, is_main: true, ...base },
    { id: 'trip', owner_id: 'u', parent_folder_id: 'main', name: 'trip/2027', color: '#000', avatar: null, pinned: false, is_shared: false, is_main: false, ...base },
  ]);
  await d.notes.bulkPut([
    { id: 'mc', folder_id: 'main', author_id: 'u', type: 'chat', title: null, is_central: true, pinned: false, ...base },
    { id: 'pk', folder_id: 'trip', author_id: 'u', type: 'chat', title: 'Packing', is_central: false, pinned: false, ...base },
  ]);
  await d.note_versions.bulkPut([
    { id: 'v1', note_id: 'mc', version_number: 1, label: null, is_current: true, ...base },
    { id: 'v2', note_id: 'pk', version_number: 1, label: null, is_current: true, ...base },
  ]);
  await d.entries.bulkPut([
    { id: 'e1', version_id: 'v1', author_id: 'u', side: 'right', type: 'text', body: 'hello', edited_at: null, ...base } as any,
    { id: 'e2', version_id: 'v2', author_id: 'u', side: 'right', type: 'checklist', body: 'Bag', edited_at: null, ...base } as any,
  ]);
  await d.entry_items.bulkPut([
    { id: 'i1', entry_id: 'e2', text: 'socks', done: true, position: 0, ...base },
    { id: 'i2', entry_id: 'e2', text: 'hat', done: false, position: 1, ...base },
  ]);
  await d.media.put({ id: 'm1234567', entry_id: 'e2', note_id: null, uploader_id: 'u', type: 'image', mime: 'image/jpeg', position: 0, original_name: 'beach.jpg', display: {}, width: 1, height: 1, duration_ms: null, size_bytes: 10, display_bytes: 0, placeholder: null, caption: 'sunset', lossless: false, status: 'ready', ...base } as any);
  return d;
}

describe('export', () => {
  it('everything: one Markdown file per note in folder paths, media and data.json', async () => {
    const d = await seed();
    const p = await planExport(d, { kind: 'all' });
    expect(p.files.map((f) => f.name).sort()).toEqual(['README.txt', 'data.json', 'main/Chat.md', 'main/trip 2027/Packing.md', 'media/m1234567-beach.jpg']);
    const md = p.files.find((f) => f.name.endsWith('Packing.md'))!.text!;
    expect(md).toContain('1. [x] socks');
    expect(md).toContain('2. [ ] hat');
    expect(md).toContain('![sunset](../../media/m1234567-beach.jpg)');
    expect(JSON.parse(p.files.find((f) => f.name === 'data.json')!.text!).entries).toHaveLength(2);
  });

  it('a folder exports only its subtree; a note only itself', async () => {
    const d = await seed();
    expect((await planExport(d, { kind: 'folder', id: 'trip' })).files.map((f) => f.name)).toContain('main/trip 2027/Packing.md');
    expect((await planExport(d, { kind: 'folder', id: 'trip' })).files.map((f) => f.name)).not.toContain('main/Chat.md');
    const one = await planExport(d, { kind: 'note', id: 'mc' });
    expect(one.files.filter((f) => f.name.endsWith('.md')).map((f) => f.name)).toEqual(['main/Chat.md']);
    expect(one.mediaCount).toBe(0);
  });

  it('whiteboards point to their picture and drawing file', () => {
    const md = noteMarkdown('Board', 'main', [], [], [], [], 'whiteboard');
    expect(md).toContain('![Board](Board.png)');
    expect(md).toContain('Board.excalidraw');
  });
});
