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
  /** Locked: everything in it is sealed (see src/lib/locks.ts). */
  locked?: boolean;
  created_at: string;
  updated_at: string;
}

export interface FolderMember {
  folder_id: string;
  user_id: string;
  role: 'owner' | 'member';
  display_name: string | null;
  can_add?: boolean;
  can_edit?: boolean;
  can_delete?: boolean;
  can_invite?: boolean;
  reminders_opt_out?: boolean;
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
  /** Sticky color chosen by the user (null = automatic). */
  color?: string | null;
  /** A gathering note: every message anywhere with this word shows in it (kept up to date). */
  search_query?: string | null;
  /** Messages taken out of a gathering note (they stay where they were written). */
  search_hidden?: string[];
  /** Locked: its contents are sealed and need the PIN (see src/lib/locks.ts). */
  locked?: boolean;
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
  /** Who made the latest edit (set by the server). */
  edited_by?: string | null;
  updated_at: string;
}

/** An earlier text of a bubble: what it said, who wrote that, and when. */
export interface EntryEdit {
  id: string;
  entry_id: string;
  body: string;
  written_by: string | null;
  written_at: string;
  created_at: string;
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

export type DisplaySize = 'thumb' | 'medium' | 'large';
export type ImageFormat = 'avif' | 'webp';

export interface DisplayCopy {
  w: number;
  h: number;
  files: Partial<Record<ImageFormat, { name: string; bytes: number }>>;
}

export interface Media {
  id: string;
  entry_id: string | null;
  note_id: string | null;
  uploader_id: string;
  type: 'image' | 'video';
  mime: string;
  position: number;
  original_name: string;
  /** Display copies by size, plus "rev" bumped when they are regenerated. */
  display: Partial<Record<DisplaySize, DisplayCopy>> & { rev?: number };
  width: number | null;
  height: number | null;
  duration_ms: number | null;
  size_bytes: number;
  display_bytes: number;
  placeholder: string | null;
  caption: string | null;
  lossless: boolean;
  status: 'pending' | 'ready';
  /** Set by the server on the copy someone keeps when they leave a shared folder. */
  copy_of?: string | null;
  /** In a locked note: its files are encrypted (see src/lib/locks.ts). */
  sealed?: boolean;
  created_at: string;
  updated_at: string;
}

/** A file attached to a message, before it is processed. */
export interface MediaDraft {
  id: string;
  type: 'image' | 'video';
  mime: string;
  original_name: string;
  size_bytes: number;
}

export type Pin = { kind: 'search'; term: string } | { kind: 'folder'; id: string };

export interface Prefs {
  theme?: 'system' | 'light' | 'dark';
  accent?: string;
  base?: 'gray' | 'slate' | 'warm';
  autoOpenFolderId?: string | null;
  /** Largest single upload, in MB. */
  uploadLimitMb?: number;
  imageQuality?: 'standard' | 'high';
  /** Storage budget shown on the meter, in GB. */
  storageBudgetGb?: number;
  /** Notification settings (see src/shared/reminders.ts for defaults). */
  notify?: Record<string, any>;
  /** IANA time zone of the person's device, for reminders. */
  timezone?: string;
  /** Chips on the home screen, in order: pinned searches and pinned folders. */
  pins?: Pin[];
  /** Sticky order per folder, set by dragging on desktop (folderId -> note ids). */
  stickyOrder?: Record<string, string[]>;
  /** In-app sounds (see src/lib/sounds.ts). */
  sounds?: Partial<import('../lib/sounds').SoundPrefs>;
  /** My own names for friends (user id → nickname); only I see them. */
  nicknames?: Record<string, string>;
  /** Reading text size. */
  textSize?: 'small' | 'normal' | 'large' | 'xl';
  /** Any background colour (replaces the base's background); null = the base's. */
  bgColor?: string | null;
  /** A picture behind the chats (a small JPEG data URL), and how much it's faded (0–90 %). */
  bgImage?: string | null;
  bgFade?: number;
  /** Folder order set by dragging on a computer: "top" or a parent folder's id -> folder ids. */
  folderOrder?: Record<string, string[]>;
  /** The first-time tutorial banner was started or closed. */
  tutorialSeen?: boolean;
}

export interface NoteDate {
  id: string;
  version_id: string;
  entry_id: string | null;
  start_date: string; // YYYY-MM-DD
  end_date: string | null;
  start_time: string | null; // HH:MM
  end_time: string | null;
  repeats_yearly: boolean;
  /** Repeat other than yearly (see src/shared/dates.ts). */
  repeat?: 'daily' | 'weekdays' | 'weekends' | 'weekly' | 'monthly' | null;
  /** Last day a repeat can happen on; null = forever. */
  repeat_until?: string | null;
  reminder: boolean;
  reminder_offset: number | null;
  created_at: string;
  updated_at: string;
}

export interface Whiteboard {
  note_id: string;
  /** Excalidraw scene: { elements, appState, files: { [fileId]: mediaId } } */
  scene_json: { elements?: unknown[]; appState?: Record<string, unknown>; files?: Record<string, string> };
  preview_image: string | null;
  search_text: string;
  created_at: string;
  updated_at: string;
}

export interface LinkFolder {
  id: string;
  user_id: string;
  parent_id: string | null;
  name: string;
  color: string;
  created_at: string;
  updated_at: string;
}

export interface SavedLink {
  id: string;
  user_id: string;
  link_folder_id: string | null;
  title: string;
  url: string;
  icon: string | null;
  view_mode: 'auto' | 'embed' | 'browser';
  created_at: string;
  updated_at: string;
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
  | 'settings'
  | 'media'
  | 'note_dates'
  | 'whiteboards'
  | 'link_folders'
  | 'saved_links'
  | 'entry_edits';

/** Tables the client may write through apply_batch. */
export type WritableTable = 'folders' | 'notes' | 'note_versions' | 'entries' | 'entry_items' | 'settings' | 'profiles' | 'media' | 'note_dates' | 'whiteboards' | 'link_folders' | 'saved_links';

export type Op =
  | { t: WritableTable; op: 'insert'; row: Record<string, unknown> }
  | { t: WritableTable; op: 'update'; row: Record<string, unknown> }
  | { t: WritableTable; op: 'delete'; id: string };

export const keyOf = (t: WritableTable) => (t === 'settings' ? 'user_id' : t === 'whiteboards' ? 'note_id' : 'id');
