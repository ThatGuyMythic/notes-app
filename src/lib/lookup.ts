import type { Lookup } from '../shared/resolver';
import type { LocalDb } from './db';

/** Resolver lookups against the local database, limited to the user's own folders. */
export function localLookup(d: LocalDb, userId: string): Lookup {
  return {
    folders: () => d.folders.where('owner_id').equals(userId).toArray(),
    notes: async () => {
      const ids = await d.folders.where('owner_id').equals(userId).primaryKeys();
      return d.notes.where('folder_id').anyOf(ids).toArray();
    },
    currentVersion: async (noteId) => {
      const vs = await d.note_versions.where('note_id').equals(noteId).toArray();
      return vs.find((v) => v.is_current) ?? vs.sort((a, b) => b.version_number - a.version_number)[0];
    },
    versions: (noteId) => d.note_versions.where('note_id').equals(noteId).toArray(),
    entries: (versionId) => d.entries.where('version_id').equals(versionId).toArray(),
    items: (entryId) => d.entry_items.where('entry_id').equals(entryId).toArray(),
  };
}
