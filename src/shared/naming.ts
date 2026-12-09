// Naming rules. The server enforces the same rules in
// supabase/migrations/*_stage1.sql (private.name_problem and friends);
// keep the two in step.
import type { Folder, Note } from './types';

export const RESERVED = ['pin', 'unpin', 'undo', 'central'] as const;
export const MAX_NAME = 80;

const same = (a: string | null | undefined, b: string) => (a ?? '').toLowerCase() === b.toLowerCase();

/** Returns why a folder name or note title is not allowed, or null if it is fine. */
export function nameProblem(n: string): string | null {
  if (!n || n.trim() === '') return "Name can't be empty";
  if (n !== n.trim()) return "Name can't start or end with a space";
  if (n.length > MAX_NAME) return `Name is too long (${MAX_NAME} characters max)`;
  if (n.includes('\n')) return "Name can't contain line breaks";
  if ((RESERVED as readonly string[]).includes(n.toLowerCase())) return `"${n}" is a reserved word`;
  if (n.includes(' *') || n.includes(' ~') || n.includes(' #')) return 'Name can\'t contain " *", " ~" or " #"';
  if ('#*~@+'.includes(n[0])) return "Name can't start with # * ~ @ or +";
  return null;
}

/**
 * Checks a folder name against the user's own folders (any depth) and note titles.
 * `folders` and `notes` are the user's personal folders and the notes inside them.
 */
export function folderNameProblem(
  name: string,
  folders: Pick<Folder, 'id' | 'name'>[],
  notes: Pick<Note, 'id' | 'title'>[],
  exceptFolderId?: string,
): string | null {
  const basic = nameProblem(name);
  if (basic) return basic;
  if (folders.some((f) => f.id !== exceptFolderId && same(f.name, name))) return `A folder named "${name}" already exists`;
  if (notes.some((n) => n.title !== null && same(n.title, name)))
    return `"${name}" is already a note title; folder names can't match note titles`;
  return null;
}

/** Checks a note title for a note that is (or will be) in folderId. */
export function noteTitleProblem(
  title: string,
  folderId: string,
  folders: Pick<Folder, 'id' | 'name'>[],
  notes: Pick<Note, 'id' | 'title' | 'folder_id'>[],
  exceptNoteId?: string,
): string | null {
  const basic = nameProblem(title);
  if (basic) return basic;
  if (notes.some((n) => n.id !== exceptNoteId && n.folder_id === folderId && n.title !== null && same(n.title, title)))
    return `A note titled "${title}" already exists in this folder`;
  if (folders.some((f) => same(f.name, title))) return `"${title}" is a folder name; note titles can't match folder names`;
  return null;
}

/** True if moving folder `id` under `newParentId` would put it inside itself. */
export function wouldCycle(id: string, newParentId: string | null, folders: Pick<Folder, 'id' | 'parent_folder_id'>[]) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  let cur = newParentId;
  for (let i = 0; cur && i < 64; i++) {
    if (cur === id) return true;
    cur = byId.get(cur)?.parent_folder_id ?? null;
  }
  return false;
}
