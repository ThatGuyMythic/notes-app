// Friends tab, plus the Share and Members sheets for shared folders.
import { useLiveQuery } from 'dexie-react-hooks';
import { useCallback, useEffect, useState } from 'react';
import { currentUser, savePrefs, toast } from '../lib/app';
import { db } from '../lib/db';
import type { ViewFolder } from '../lib/folders';
import {
  addFriend, answerFriend, answerInvite, inviteToFolder, leaveFolder, listFriends, listInvites, removeFriend, removeMember,
  setFolderReminders, setMemberPermissions, setMyFolderName, stopSharing, type Friend, type Invite,
} from '../lib/sharing';
import { Icon } from './Icon';
import { useFolderMembers, useNameOf, usePrefs } from './hooks';
import { NavButton } from './nav';
import { Sheet, useUi } from './ui';

function Person({ name, username, size = 36 }: { name: string; username?: string; size?: number }) {
  return (
    <span className="person">
      <span className="person-avatar" style={{ width: size, height: size, fontSize: size * 0.42, background: personColor(username ?? name) }}>
        {(name || '?').charAt(0).toUpperCase()}
      </span>
      <span className="row-main">
        <span className="row-title">{name}</span>
        {username && <span className="row-sub">@{username}</span>}
      </span>
    </span>
  );
}

const PERSON_COLORS = ['#e8875b', '#5aa9e6', '#7bc47f', '#b48ee0', '#e6b84f', '#e07a9a', '#4fc1c0', '#8d9bb0'];
export function personColor(key: string) {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return PERSON_COLORS[h % PERSON_COLORS.length];
}

function useServerList<T>(load: () => Promise<[T[] | null, string | null]>) {
  const [items, setItems] = useState<T[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    const [list, err] = await load();
    setError(err);
    if (list) setItems(list);
    else if (!items) setItems([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    void refresh();
    const onFocus = () => document.visibilityState === 'visible' && void refresh();
    document.addEventListener('visibilitychange', onFocus);
    const t = setInterval(refresh, 30_000);
    return () => {
      document.removeEventListener('visibilitychange', onFocus);
      clearInterval(t);
    };
  }, [refresh]);
  return { items, error, refresh };
}

export function FriendsScreen() {
  const nameOf = useNameOf();
  const nicknames = usePrefs().nicknames;
  const ui = useUi();
  const friends = useServerList<Friend>(listFriends);
  const invites = useServerList<Invite>(listInvites);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const refresh = () => Promise.all([friends.refresh(), invites.refresh()]);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    toast(await addFriend(name.trim()));
    setBusy(false);
    setName('');
    await refresh();
  }

  const list = friends.items ?? [];
  const incoming = list.filter((f) => f.status === 'pending' && f.incoming);
  const sent = list.filter((f) => f.status === 'pending' && !f.incoming);
  const accepted = list.filter((f) => f.status === 'accepted');

  function friendMenu(f: Friend) {
    ui.actions(nameOf(f.user_id, f.display_name, f.username), [
      ...(f.status === 'accepted'
        ? [{
            label: nicknames[f.user_id] ? 'Change nickname' : 'Give a nickname',
            hint: 'Only you see it',
            run: async () => {
              const n = await ui.prompt(`Your name for @${f.username} (only you see it; leave empty to remove)`, nicknames[f.user_id] ?? '', 'Save');
              if (n === null) return;
              const next = { ...nicknames };
              if (n.trim()) next[f.user_id] = n.trim().slice(0, 40);
              else delete next[f.user_id];
              await savePrefs({ nicknames: next });
            },
          }]
        : []),
      {
        label: f.status === 'accepted' ? 'Remove friend' : 'Cancel request',
        danger: true,
        run: async () => {
          if (f.status === 'accepted' && !(await ui.confirm(`Remove ${nameOf(f.user_id, f.display_name, f.username)} as a friend? Folders you already share stay shared.`, 'Remove'))) return;
          const err = await removeFriend(f.user_id);
          if (err) toast(err);
          await refresh();
        },
      },
    ]);
  }

  return (
    <div className="screen">
      <header className="top">
        <div className="title-block"><h1>Friends</h1></div>
        <NavButton />
      </header>
      <div className="scroll friends">
        <form className="add-friend" data-tour="add-friend" onSubmit={add}>
          <input className="field" placeholder="Add a friend by username" autoCapitalize="none" autoCorrect="off" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn primary" disabled={busy || !name.trim()}>Add</button>
        </form>
        {(friends.error || invites.error) && <p className="hint">{friends.error ?? invites.error}</p>}

        {(invites.items ?? []).length > 0 && (
          <section>
            <h2 className="section-title">Folder invites</h2>
            {(invites.items ?? []).map((i) => (
              <div key={i.invite_id} className="row card-row">
                <span className="avatar" style={{ ['--c' as string]: i.folder_color, width: 40, height: 40 }}><Icon name="group" size={18} /></span>
                <span className="row-main">
                  <span className="row-title">{i.folder_name}</span>
                  <span className="row-sub">from {i.inviter_name} · {i.members} {i.members === 1 ? 'person' : 'people'}</span>
                </span>
                <button className="btn small" onClick={async () => { const e = await answerInvite(i.invite_id, false); if (e) toast(e); await refresh(); }}>Decline</button>
                <button
                  className="btn primary small"
                  onClick={async () => {
                    const e = await answerInvite(i.invite_id, true);
                    toast(e ?? `Joined “${i.folder_name}”. It's in your folders.`);
                    await refresh();
                  }}
                >Join</button>
              </div>
            ))}
          </section>
        )}

        {incoming.length > 0 && (
          <section>
            <h2 className="section-title">Friend requests</h2>
            {incoming.map((f) => (
              <div key={f.friendship_id} className="row card-row">
                <Person name={nameOf(f.user_id, f.display_name, f.username)} username={f.username} />
                <button className="btn small" onClick={async () => { const e = await answerFriend(f.friendship_id, false); if (e) toast(e); await refresh(); }}>Decline</button>
                <button className="btn primary small" onClick={async () => { const e = await answerFriend(f.friendship_id, true); if (e) toast(e); await refresh(); }}>Accept</button>
              </div>
            ))}
          </section>
        )}

        <section>
          <h2 className="section-title">Friends{accepted.length ? ` · ${accepted.length}` : ''}</h2>
          {friends.items === null && <p className="hint">Loading…</p>}
          {friends.items !== null && accepted.length === 0 && (
            <div className="empty"><p>Add friends by their username. Then share any folder with them from its hold menu (“Share…”).</p></div>
          )}
          {accepted.map((f) => (
            <button key={f.friendship_id} className="row" onClick={() => friendMenu(f)}>
              <Person name={nameOf(f.user_id, f.display_name, f.username)} username={f.username} />
            </button>
          ))}
        </section>

        {sent.length > 0 && (
          <section>
            <h2 className="section-title">Waiting for an answer</h2>
            {sent.map((f) => (
              <button key={f.friendship_id} className="row" onClick={() => friendMenu(f)}>
                <Person name={nameOf(f.user_id, f.display_name, f.username)} username={f.username} />
                <span className="row-sub">sent</span>
              </button>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}

/** Pick friends to invite into a folder. */
export function ShareSheet({ folder, onClose }: { folder: ViewFolder; onClose: () => void }) {
  const nameOf = useNameOf();
  const [friends, setFriends] = useState<Friend[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const members = useFolderMembers(folder.id) ?? [];
  useEffect(() => {
    void listFriends().then(([l, e]) => {
      setFriends((l ?? []).filter((f) => f.status === 'accepted'));
      setError(e);
    });
  }, []);
  const inside = new Set(members.map((m) => m.user_id));
  const choices = (friends ?? []).filter((f) => !inside.has(f.user_id));
  return (
    <Sheet title={`Share “${folder.name}”`} onClose={onClose}>
      <p className="sheet-text">Friends you pick get an invite. Once they join they see everything in this folder and its sub-folders, and can add, edit and delete (you can change that per person under Members).</p>
      {error && <p className="hint">{error}</p>}
      <div className="actions scroll">
        {friends === null && <p className="hint">Loading…</p>}
        {friends !== null && choices.length === 0 && <p className="hint">{friends.length ? 'All your friends are already in this folder.' : 'Add friends in the Friends tab first.'}</p>}
        {choices.map((f) => (
          <label key={f.user_id} className="action check-row">
            <input
              type="checkbox"
              checked={picked.has(f.user_id)}
              onChange={(e) => {
                const next = new Set(picked);
                if (e.target.checked) next.add(f.user_id);
                else next.delete(f.user_id);
                setPicked(next);
              }}
            />
            <Person name={nameOf(f.user_id, f.display_name, f.username)} username={f.username} size={30} />
          </label>
        ))}
      </div>
      <div className="row-buttons">
        <button className="btn" onClick={onClose}>Cancel</button>
        <button
          className="btn primary"
          disabled={picked.size === 0}
          onClick={async () => {
            const err = await inviteToFolder(folder.id, [...picked]);
            toast(err ?? `Invite${picked.size > 1 ? 's' : ''} sent.`);
            if (!err) onClose();
          }}
        >Invite</button>
      </div>
    </Sheet>
  );
}

/** Who's in a shared folder, what each may do, and leaving / stopping. */
export function MembersSheet({ folder, onClose }: { folder: ViewFolder; onClose: () => void }) {
  const names = useNameOf();
  const ui = useUi();
  const me = currentUser();
  const members = useFolderMembers(folder.id) ?? [];
  const profiles = useLiveQuery(() => db.profiles.bulkGet(members.map((m) => m.user_id)), [members.map((m) => m.user_id).join()]) ?? [];
  const iOwn = folder.owner_id === me;
  const mine = members.find((m) => m.user_id === me);
  const nameOf = (uid: string) => {
    const p = profiles.find((x) => x?.id === uid);
    return p ? names(p.id, p.display_name, p.username) : 'Someone';
  };
  const sorted = [...members].sort((a, b) => (a.role === 'owner' ? -1 : b.role === 'owner' ? 1 : nameOf(a.user_id).localeCompare(nameOf(b.user_id))));
  const done = (err: string | null) => err && toast(err);

  return (
    <Sheet title={`People in “${folder.name}”`} onClose={onClose}>
      <div className="actions scroll members">
        {sorted.map((m) => {
          const p = profiles.find((x) => x?.id === m.user_id);
          const perms = { add: m.can_add !== false, edit: m.can_edit !== false, delete: m.can_delete !== false, invite: m.can_invite === true };
          return (
            <div key={m.user_id} className="member">
              <div className="member-head">
                <Person name={nameOf(m.user_id) + (m.user_id === me ? ' (you)' : '')} username={p?.username} size={32} />
                <span className="row-sub">{m.role === 'owner' ? 'owner' : ''}</span>
                {iOwn && m.role !== 'owner' && (
                  <button
                    className="icon-btn small"
                    aria-label={`Remove ${nameOf(m.user_id)}`}
                    onClick={async () => {
                      if (await ui.confirm(`Remove ${nameOf(m.user_id)} from “${folder.name}”? They keep their own copy of it as it is now.`, 'Remove')) done(await removeMember(folder.id, m.user_id));
                    }}
                  >×</button>
                )}
              </div>
              {m.role !== 'owner' && (
                <div className="perm-row">
                  {(['add', 'edit', 'delete', 'invite'] as const).map((k) => (
                    <label key={k} className={`perm${perms[k] ? ' on' : ''}${iOwn ? '' : ' readonly'}`}>
                      <input
                        type="checkbox"
                        checked={perms[k]}
                        disabled={!iOwn}
                        onChange={async (e) => done(await setMemberPermissions(folder.id, m.user_id, { ...perms, [k]: e.target.checked }))}
                      />
                      {k === 'add' ? 'Add' : k === 'edit' ? 'Edit' : k === 'delete' ? 'Delete' : 'Invite'}
                    </label>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {folder.joined && mine && (
        <div className="actions">
          <button
            className="action"
            onClick={async () => {
              const n = await ui.prompt('Your name for this folder (only you see it)', folder.name);
              if (n) done(await setMyFolderName(folder.id, n));
            }}
          >Rename (just for me)</button>
          <button className="action" onClick={async () => done(await setFolderReminders(folder.id, !!mine.reminders_opt_out))}>
            {mine.reminders_opt_out ? 'Turn reminders from this folder on' : 'Turn reminders from this folder off'}
          </button>
          <button
            className="action danger"
            onClick={async () => {
              if (await ui.confirm(`Leave “${folder.name}”? You'll keep your own copy of everything in it as it is now; the others keep the folder.`, 'Leave')) {
                const err = await leaveFolder(folder.id);
                toast(err ?? `You left “${folder.name}”. Your copy is in your folders.`);
                if (!err && ui.route.name !== 'folders') ui.reset({ name: 'folders' });
              }
            }}
          >Leave folder</button>
        </div>
      )}
      {iOwn && members.length > 1 && (
        <div className="actions">
          <button className="action" onClick={() => ui.show(<ShareSheet folder={folder} onClose={ui.close} />)}>Invite more friends</button>
          <button
            className="action danger"
            onClick={async () => {
              if (await ui.confirm(`Stop sharing “${folder.name}”? Everyone else keeps their own copy as it is now.`, 'Stop sharing')) done(await stopSharing(folder.id));
            }}
          >Stop sharing</button>
        </div>
      )}
    </Sheet>
  );
}
