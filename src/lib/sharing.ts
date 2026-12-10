// Friends and shared folders. These go straight to the server (they need the
// other person's side too), then a sync brings the results down.
import { backend, BackendError } from '../services/backend';
import { db } from './db';
import { sync } from './app';

export interface Friend {
  friendship_id: string;
  user_id: string;
  username: string;
  display_name: string;
  avatar: string | null;
  status: 'pending' | 'accepted';
  incoming: boolean;
  since: string;
}

export interface Invite {
  invite_id: string;
  folder_id: string;
  folder_name: string;
  folder_color: string;
  inviter_name: string;
  members: number;
  created_at: string;
}

const offline = "You're offline — friends and sharing need a connection.";

/** Runs a server call; returns [result, null] or [null, error message]. */
async function call<T>(fn: string, args?: Record<string, unknown>): Promise<[T | null, string | null]> {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return [null, offline];
  try {
    return [await backend.rpc<T>(fn, args), null];
  } catch (e) {
    const err = e instanceof BackendError ? e : null;
    return [null, err?.kind === 'network' ? offline : (e as Error).message];
  }
}

export const listFriends = () => call<Friend[]>('my_friends');
export const listInvites = () => call<Invite[]>('my_invites');

export async function addFriend(username: string) {
  const [msg, err] = await call<string>('send_friend_request', { p_username: username });
  return err ?? msg ?? '';
}

export async function answerFriend(id: string, accept: boolean) {
  return (await call('respond_friend_request', { p_id: id, p_accept: accept }))[1];
}

export async function removeFriend(userId: string) {
  return (await call('remove_friend', { p_user: userId }))[1];
}

export async function inviteToFolder(folderId: string, userIds: string[]) {
  const [, err] = await call<number>('invite_to_folder', { p_folder: folderId, p_users: userIds });
  return err;
}

export async function answerInvite(id: string, accept: boolean) {
  const [, err] = await call<string | null>('respond_folder_invite', { p_invite: id, p_accept: accept });
  if (!err && accept) sync.kick(0);
  return err;
}

export async function setMemberPermissions(folderId: string, userId: string, p: { add: boolean; edit: boolean; delete: boolean; invite: boolean }) {
  const [, err] = await call('set_member_permissions', { p_folder: folderId, p_user: userId, p_add: p.add, p_edit: p.edit, p_delete: p.delete, p_invite: p.invite });
  if (!err) sync.kick(0);
  return err;
}

export async function setMyFolderName(folderId: string, name: string) {
  const [, err] = await call('set_my_folder_name', { p_folder: folderId, p_name: name });
  if (!err) {
    // show it straight away; the next sync confirms it
    const me = (await db.meta.get('userId'))?.value as string | undefined;
    if (me) await db.folder_members.update([folderId, me], { display_name: name.trim() });
    sync.kick(0);
  }
  return err;
}

export async function setFolderReminders(folderId: string, on: boolean) {
  const [, err] = await call('set_folder_reminders', { p_folder: folderId, p_on: on });
  if (!err) sync.kick(0);
  return err;
}

export async function leaveFolder(folderId: string) {
  const [, err] = await call<string>('leave_folder', { p_folder: folderId });
  if (!err) sync.kick(0);
  return err;
}

export async function removeMember(folderId: string, userId: string) {
  const [, err] = await call('remove_member', { p_folder: folderId, p_user: userId });
  if (!err) sync.kick(0);
  return err;
}

export async function stopSharing(folderId: string) {
  const [, err] = await call('stop_sharing', { p_folder: folderId });
  if (!err) sync.kick(0);
  return err;
}

/** Start editing a bubble in a shared folder. Returns null, or who is editing it. */
export async function lockEntry(entryId: string): Promise<string | null> {
  const [r, err] = await call<{ ok: boolean; holder?: string | null; reason?: string }>('acquire_edit_lock', { p_entry: entryId });
  if (err === offline) return null; // offline: the edit is kept as a second bubble if it clashes
  if (err) return err;
  if (r && !r.ok) return r.reason ?? `${r.holder ?? 'Someone'} is editing this right now.`;
  return null;
}

export function unlockEntry(entryId: string) {
  void call('release_edit_lock', { p_entry: entryId });
}
