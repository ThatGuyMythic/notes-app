// Row shapes shared by the app, the sync layer and (later) the texting-number service.

export type Side = 'left' | 'right';

export interface Profile {
  id: string;
  username: string;
  display_name: string;
  avatar: string | null;
  created_at: string;
  updated_at: string;
}

export interface Folder {
  id: string;
  owner_id: string;
  parent_folder_id: string | null;
  name: string;
  color: string;
  avatar: string | null;
  pinned: boolean;
  is_shared: boolean;
  is_main: boolean;
  created_at: string;
  updated_at: string;
}

export interface FolderMember {
  folder_id: string;
  user_id: string;
  role: 'owner' | 'member';
  display_name: string | null;
  updated_at: string;
}

export interface Note {
  id: string;
  folder_id: string;
  author_id: string;
  type: 'chat' | 'whiteboard';
  title: string | null;
  is_central: boolean;
  pinned: boolean;
  created_at: string;
  updated_at: string;
}

export interface NoteVersion {
  id: string;
  note_id: string;
  version_number: number;
  label: string | null;
  is_current: boolean;
  created_at: string;
  updated_at: string;
}

export interface Entry {
  id: string;
  version_id: string;
  author_id: string;
  side: Side;
  type: 'text' | 'checklist' | 'media' | 'link';
  /** Text of the bubble; for a checklist, the list name. */
  body: string;
  created_at: string;
  edited_at: string | null;
  updated_at: string;
}

export interface EntryItem {
  id: string;
  entry_id: string;
  text: string;
  done: boolean;
  position: number;
  created_at: string;
  updated_at: string;
}

export interface Prefs {
  theme?: 'system' | 'light' | 'dark';
  accent?: string;
  base?: 'gray' | 'slate' | 'warm';
  autoOpenFolderId?: string | null;
}

export interface Settings {
  user_id: string;
  prefs: Prefs;
  updated_at: string;
}

export type SyncedTable =
  | 'profiles'
  | 'folders'
  | 'folder_members'
  | 'notes'
  | 'note_versions'
  | 'entries'
  | 'entry_items'
  | 'settings';

/** Tables the client may write through apply_batch. */
export type WritableTable = 'folders' | 'notes' | 'note_versions' | 'entries' | 'entry_items' | 'settings' | 'profiles';

export type Op =
  | { t: WritableTable; op: 'insert'; row: Record<string, unknown> }
  | { t: WritableTable; op: 'update'; row: Record<string, unknown> }
  | { t: WritableTable; op: 'delete'; id: string };

export const keyOf = (t: WritableTable) => (t === 'settings' ? 'user_id' : 'id');
