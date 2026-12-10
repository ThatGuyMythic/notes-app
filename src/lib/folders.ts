// Folders as this person sees them. The local database holds every folder they
// can reach: their own, and folders shared with them (with everything inside).
// A folder someone shared with you shows under the name you gave it, at the top
// level (its real parent belongs to the other person).
import type { Folder, FolderMember } from '../shared/types';
import type { LocalDb } from './db';

export interface ViewFolder extends Folder {
  /** Someone else can see this folder (it, or a folder it's in, is shared). */
  shared: boolean;
  /** Shared with me by someone else, and I joined it directly (I can leave it). */
  joined: boolean;
  /** The folder's real name (name may be my own name for it). */
  realName: string;
}

export type Perm = 'add' | 'edit' | 'delete' | 'invite';

export function viewFolders(folders: Folder[], members: FolderMember[], me: string): ViewFolder[] {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const mine = new Map(members.filter((m) => m.user_id === me).map((m) => [m.folder_id, m]));
  const people = new Map<string, number>();
  for (const m of members) people.set(m.folder_id, (people.get(m.folder_id) ?? 0) + 1);
  const sharedHere = (f: Folder) => f.is_shared || (people.get(f.id) ?? 0) > 1;
  const isShared = (f: Folder): boolean => {
    let cur: Folder | undefined = f;
    for (let i = 0; cur && i < 64; i++) {
      if (sharedHere(cur)) return true;
      cur = cur.parent_folder_id ? byId.get(cur.parent_folder_id) : undefined;
    }
    return false;
  };
  return folders.map((f) => {
    const m = mine.get(f.id);
    const joined = f.owner_id !== me && !!m && m.role !== 'owner';
    return {
      ...f,
      realName: f.name,
      name: joined && m?.display_name ? m.display_name : f.name,
      parent_folder_id: f.parent_folder_id && byId.has(f.parent_folder_id) && !joined ? f.parent_folder_id : null,
      shared: isShared(f),
      joined,
    };
  });
}

export async function loadViewFolders(d: LocalDb, me: string) {
  const [folders, members] = await Promise.all([d.folders.toArray(), d.folder_members.toArray()]);
  return viewFolders(folders, members, me);
}

/** What I may do in a folder: the nearest membership row up the chain decides. */
export function permIn(folderId: string, perm: Perm, folders: Folder[], members: FolderMember[], me: string): boolean {
  const byId = new Map(folders.map((f) => [f.id, f]));
  let cur = byId.get(folderId);
  for (let i = 0; cur && i < 64; i++) {
    const m = members.find((x) => x.folder_id === cur!.id && x.user_id === me);
    if (m) {
      if (m.role === 'owner') return true;
      return perm === 'add' ? m.can_add !== false : perm === 'edit' ? m.can_edit !== false : perm === 'delete' ? m.can_delete !== false : m.can_invite === true;
    }
    cur = cur.parent_folder_id ? byId.get(cur.parent_folder_id) : undefined;
  }
  // nothing found locally (still syncing): let the server decide
  return true;
}

/** The folder at the top of a share that contains folderId (or null if not shared). */
export function shareRootOf(folderId: string, folders: ViewFolder[]): ViewFolder | null {
  const byId = new Map(folders.map((f) => [f.id, f]));
  let cur = byId.get(folderId);
  let top: ViewFolder | null = null;
  for (let i = 0; cur && i < 64; i++) {
    if (cur.is_shared || cur.joined) top = cur;
    cur = cur.parent_folder_id ? byId.get(cur.parent_folder_id) : undefined;
  }
  return top;
}
