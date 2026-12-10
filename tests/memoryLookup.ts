import type { Lookup, Env } from '../src/shared/resolver';
import type { Entry, EntryItem, Folder, Note, NoteVersion, Op } from '../src/shared/types';

/** Tiny in-memory database for resolver tests. */
export class MemDb implements Lookup {
  folders_: Folder[] = [];
  notes_: Note[] = [];
  versions_: NoteVersion[] = [];
  entries_: Entry[] = [];
  items_: EntryItem[] = [];
  media_: Record<string, unknown>[] = [];
  dates_: Record<string, any>[] = [];
  private n = 0;
  readonly userId = 'user';
  env: Env = { userId: this.userId, now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, this.n)).toISOString(), newId: () => `id${++this.n}`, today: () => '2026-12-09' };

  async folders() { return this.folders_; }
  async notes() { return this.notes_; }
  async currentVersion(noteId: string) { return this.versions_.find((v) => v.note_id === noteId && v.is_current); }
  async versions(noteId: string) { return this.versions_.filter((v) => v.note_id === noteId); }
  async entries(versionId: string) { return this.entries_.filter((e) => e.version_id === versionId); }
  async items(entryId: string) { return this.items_.filter((i) => i.entry_id === entryId); }

  apply(ops: Op[]) {
    const table: Record<string, any[]> = {
      folders: this.folders_, notes: this.notes_, note_versions: this.versions_, entries: this.entries_, entry_items: this.items_, media: this.media_, note_dates: this.dates_,
    };
    for (const op of ops) {
      const t = table[op.t];
      if (op.op === 'insert') t.push({ ...op.row });
      else if (op.op === 'update') Object.assign(t.find((r) => r.id === op.row.id), op.row);
      else t.splice(t.findIndex((r) => r.id === op.id), 1);
    }
  }

  /** A fresh account: main folder with its central note and v1. */
  static withMain() {
    const db = new MemDb();
    const now = db.env.now();
    db.folders_.push({ id: 'main', owner_id: 'user', parent_folder_id: null, name: 'main', color: '#7aa7d9', avatar: null, pinned: false, is_shared: false, is_main: true, created_at: now, updated_at: now });
    db.notes_.push({ id: 'main-c', folder_id: 'main', author_id: 'user', type: 'chat', title: null, is_central: true, pinned: false, created_at: now, updated_at: now });
    db.versions_.push({ id: 'main-v', note_id: 'main-c', version_number: 1, label: null, is_current: true, created_at: now, updated_at: now });
    return db;
  }
}
