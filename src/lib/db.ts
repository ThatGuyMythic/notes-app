// Local database (IndexedDB via Dexie). The app always reads and writes here
// first; the sync layer copies changes to and from Supabase.
import Dexie, { type Table } from 'dexie';
import type { UndoRecord } from './undo';
import { linkedIds } from '../shared/links';
import type { LinkPreview } from '../services/previews';
import type { EntryEdit, LinkFolder, SavedLink, Whiteboard, NoteDate, Entry, EntryItem, Folder, FolderMember, Media, Note, NoteVersion, Op, Profile, Settings } from '../shared/types';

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

/** File bytes kept on this device: originals until uploaded, display copies as a cache. */
export interface StoredBlob {
  media_id: string;
  name: string;
  kind: 'original' | 'display';
  blob: Blob;
  /** display.rev the copy belongs to */
  rev: number;
  uploaded: boolean;
  savedAt: string;
}

/** Background work for one media item. */
export interface MediaJob {
  media_id: string;
  stage: 'process' | 'upload' | 'regenerate' | 'copy';
  /** copy: the media row whose stored files this row gets copies of */
  from?: string;
  attempts: number;
  nextAt: number;
  error?: string;
}

export interface Meta {
  key: string;
  value: unknown;
}

export class LocalDb extends Dexie {
  profiles!: Table<Profile, string>;
  entry_edits!: Table<EntryEdit, string>;
  link_previews!: Table<LinkPreview, string>;
  folders!: Table<Folder, string>;
  folder_members!: Table<FolderMember, [string, string]>;
  notes!: Table<Note, string>;
  note_versions!: Table<NoteVersion, string>;
  entries!: Table<Entry, string>;
  entry_items!: Table<EntryItem, string>;
  settings!: Table<Settings, string>;
  media!: Table<Media, string>;
  blobs!: Table<StoredBlob, [string, string]>;
  media_jobs!: Table<MediaJob, string>;
  undo_log!: Table<UndoRecord, string>;
  note_dates!: Table<NoteDate, string>;
  whiteboards!: Table<Whiteboard, string>;
  link_folders!: Table<LinkFolder, string>;
  saved_links!: Table<SavedLink, string>;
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
    this.version(2).stores({
      media: 'id, entry_id, note_id, uploader_id',
      blobs: '[media_id+name], media_id',
      media_jobs: 'media_id, nextAt',
    });
    this.version(3).stores({ undo_log: 'msgId, at' });
    this.version(4).stores({ note_dates: 'id, version_id, entry_id, start_date' });
    this.version(5).stores({ whiteboards: 'note_id, updated_at', link_folders: 'id, parent_id', saved_links: 'id, link_folder_id' });
    this.version(6).stores({ entry_edits: 'id, entry_id' });
    // the notes each bubble links to, indexed, so "Linked from" doesn't read every bubble
    this.version(7)
      .stores({ entries: 'id, version_id, created_at, *note_links' })
      .upgrade((tx) =>
        tx.table('entries').toCollection().modify((e: { body: string; note_links?: string[] }) => {
          e.note_links = linkedIds(e.body ?? '', 'n');
        }),
      );
    // link previews seen on this device (not synced; fetched again after a week)
    this.version(8).stores({ link_previews: 'url' });
    this.entries.hook('creating', (_k, obj) => {
      (obj as Entry & { note_links?: string[] }).note_links = linkedIds(obj.body ?? '', 'n');
    });
    // (a put replaces the whole row, so always say what the links are now)
    this.entries.hook('updating', (mods, _k, obj) => {
      const body = 'body' in mods ? String((mods as { body?: string }).body ?? '') : obj.body ?? '';
      return { note_links: linkedIds(body, 'n') };
    });
  }
}

export const db = new LocalDb();

export const DATA_TABLES = [
  'profiles', 'folders', 'folder_members', 'notes', 'note_versions', 'entries', 'entry_items', 'settings', 'media', 'note_dates',
  'whiteboards', 'link_folders', 'saved_links', 'entry_edits',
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
