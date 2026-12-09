// Local database (IndexedDB via Dexie). The app always reads and writes here
// first; the sync layer copies changes to and from Supabase.
import Dexie, { type Table } from 'dexie';
import type { Entry, EntryItem, Folder, FolderMember, Note, NoteVersion, Op, Profile, Settings } from '../shared/types';

export interface OutboxItem {
  seq?: number;
  msgId: string;
  ops: Op[];
  /** Local-only ops that undo `ops` on this device if the server rejects them. */
  inverse: Op[];
  /** Reply bubble to update if the server rejects the change. */
  replyId?: number;
  createdAt: string;
  attempts: number;
}

export interface Reply {
  id?: number;
  /** Which chat shows it: "home" or "n:<noteId>". */
  thread: string;
  msgId: string;
  /** The message as typed, shown when its bubble landed somewhere else. */
  echo?: string;
  text: string;
  status: 'ok' | 'error' | 'rejected';
  open?: { folderId: string; noteId?: string };
  created_at: string;
}

export interface Meta {
  key: string;
  value: unknown;
}

export class LocalDb extends Dexie {
  profiles!: Table<Profile, string>;
  folders!: Table<Folder, string>;
  folder_members!: Table<FolderMember, [string, string]>;
  notes!: Table<Note, string>;
  note_versions!: Table<NoteVersion, string>;
  entries!: Table<Entry, string>;
  entry_items!: Table<EntryItem, string>;
  settings!: Table<Settings, string>;
  outbox!: Table<OutboxItem, number>;
  replies!: Table<Reply, number>;
  meta!: Table<Meta, string>;

  constructor(name = 'notes-app') {
    super(name);
    this.version(1).stores({
      profiles: 'id, username',
      folders: 'id, owner_id, parent_folder_id',
      folder_members: '[folder_id+user_id], folder_id, user_id',
      notes: 'id, folder_id',
      note_versions: 'id, note_id',
      entries: 'id, version_id, created_at',
      entry_items: 'id, entry_id',
      settings: 'user_id',
      outbox: '++seq, msgId',
      replies: '++id, thread, msgId',
      meta: 'key',
    });
  }
}

export const db = new LocalDb();

export const DATA_TABLES = [
  'profiles', 'folders', 'folder_members', 'notes', 'note_versions', 'entries', 'entry_items', 'settings',
] as const;

export async function getMeta<T>(key: string): Promise<T | undefined> {
  return (await db.meta.get(key))?.value as T | undefined;
}
export async function setMeta(key: string, value: unknown) {
  await db.meta.put({ key, value });
}

/** Wipes everything on this device (used when a different account signs in). */
export async function clearLocal(d: LocalDb = db) {
  await d.transaction('rw', d.tables, async () => {
    await Promise.all(d.tables.map((t) => t.clear()));
  });
}

/** Ask the browser not to evict our data when space runs low. */
export async function requestPersistence(): Promise<boolean | null> {
  if (!navigator.storage?.persist) return null;
  if (await navigator.storage.persisted()) return true;
  return navigator.storage.persist();
}
