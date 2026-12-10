import type { Lookup } from '../shared/resolver';
import type { LocalDb } from './db';
import { loadViewFolders } from './folders';

/** Resolver lookups against the local database: own folders and folders shared with the user (under the user's name for them). */
export function localLookup(d: LocalDb, userId: string): Lookup {
  return {
    folders: () => loadViewFolders(d, userId),
    notes: () => d.notes.toArray(),
    currentVersion: async (noteId) => {
      const vs = await d.note_versions.where('note_id').equals(noteId).toArray();
      return vs.find((v) => v.is_current) ?? vs.sort((a, b) => b.version_number - a.version_number)[0];
    },
    versions: (noteId) => d.note_versions.where('note_id').equals(noteId).toArray(),
    entries: (versionId) => d.entries.where('version_id').equals(versionId).toArray(),
    items: (entryId) => d.entry_items.where('entry_id').equals(entryId).toArray(),
  };
}
