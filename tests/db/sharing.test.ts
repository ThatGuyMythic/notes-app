// Stage 7: friends, invites, shared-folder permissions, leaving with a copy, locks,
// and the rule that nobody reaches another person's data except through a folder
// they're a member of.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { applyBatch, as, freshDb, rows, signUp, type Db } from './harness';

const A = '00000000-0000-4000-8000-0000000000a1'; // owner
const B = '00000000-0000-4000-8000-0000000000b1'; // friend, member
const C = '00000000-0000-4000-8000-0000000000c1'; // stranger
const id = (n: number) => `20000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ts = () => new Date().toISOString();

let db: Db;
const q = (user: string | null, sql: string, params: unknown[] = []) => as(db, user, (tx) => rows(tx, sql, params));
const call = (user: string, sql: string, params: unknown[] = []) => as(db, user, (tx) => tx.query(sql, params));

async function befriend(a: string, b: string, bName: string, aName: string) {
  await call(a, `select public.send_friend_request($1)`, [bName]);
  await call(b, `select public.send_friend_request($1)`, [aName]); // asking back accepts
}

/** A's folder "trip" (sub-folder "days"), a note with a bubble, list, date and picture. */
async function seedTrip() {
  await as(db, A, (tx) =>
    applyBatch(tx, [
      { t: 'folders', op: 'insert', row: { id: id(1), owner_id: A, parent_folder_id: null, name: 'trip', created_at: ts() } },
      { t: 'folders', op: 'insert', row: { id: id(2), owner_id: A, parent_folder_id: id(1), name: 'days', created_at: ts() } },
      { t: 'notes', op: 'insert', row: { id: id(3), folder_id: id(1), author_id: A, type: 'chat', title: 'plan', is_central: false, created_at: ts() } },
      { t: 'note_versions', op: 'insert', row: { id: id(4), note_id: id(3), version_number: 1, is_current: true, created_at: ts() } },
      { t: 'entries', op: 'insert', row: { id: id(5), version_id: id(4), author_id: A, side: 'right', type: 'text', body: `see ⟦n:${id(3)}|plan⟧`, created_at: ts() } },
      { t: 'entries', op: 'insert', row: { id: id(6), version_id: id(4), author_id: A, side: 'right', type: 'checklist', body: 'Pack', created_at: ts() } },
      { t: 'entry_items', op: 'insert', row: { id: id(7), entry_id: id(6), text: 'socks', position: 0 } },
      { t: 'note_dates', op: 'insert', row: { id: id(8), version_id: id(4), entry_id: id(5), start_date: '2026-12-25', reminder: true } },
      { t: 'entries', op: 'insert', row: { id: id(9), version_id: id(4), author_id: A, side: 'right', type: 'media', body: '', created_at: ts() } },
      {
        t: 'media', op: 'insert',
        row: { id: id(10), entry_id: id(9), uploader_id: A, type: 'image', mime: 'image/jpeg', original_name: 'beach.jpg', size_bytes: 10, status: 'ready', created_at: ts() },
      },
    ]),
  );
}

async function share() {
  await befriend(A, B, 'bea', 'amy');
  await call(A, `select public.invite_to_folder($1, $2)`, [id(1), [B]]);
  const [inv] = await q(B, `select invite_id from public.my_invites()`);
  await call(B, `select public.respond_folder_invite($1, true)`, [inv.invite_id]);
}

beforeAll(async () => {
  db = await freshDb();
});
beforeEach(async () => {
  db = await freshDb();
  await signUp(db, A, 'amy');
  await signUp(db, B, 'bea');
  await signUp(db, C, 'cal');
});

describe('friends', () => {
  it('request, accept by asking back or responding; strangers stay strangers', async () => {
    expect((await q(A, `select public.send_friend_request('bea') as r`))[0].r).toBe('Request sent.');
    expect((await q(A, `select public.send_friend_request('bea') as r`))[0].r).toBe('Request already sent.');
    expect((await q(A, `select public.send_friend_request('nobody') as r`))[0].r).toBe('No one has that username.');
    expect((await q(A, `select public.send_friend_request('amy') as r`))[0].r).toBe("That's you.");
    const [req] = await q(B, `select friendship_id, incoming, status from public.my_friends()`);
    expect(req).toMatchObject({ incoming: true, status: 'pending' });
    expect(await q(B, `select kind, title from public.notifications`)).toEqual([{ kind: 'friend', title: 'Friend request' }]);
    await call(B, `select public.respond_friend_request($1, true)`, [req.friendship_id]);
    expect((await q(A, `select status from public.my_friends()`))[0].status).toBe('accepted');
    // C can't see either of them, or their friendship
    expect(await q(C, `select username from public.profiles order by username`)).toEqual([{ username: 'cal' }]);
    expect(await q(C, `select id from public.friendships`)).toEqual([]);
    // B can now see A's profile
    expect((await q(B, `select username from public.profiles order by username`)).map((r) => r.username)).toEqual(['amy', 'bea']);
  });

  it('nobody can write friendships directly', async () => {
    await expect(call(C, `insert into public.friendships (requester, addressee, status) values ($1, $2, 'accepted')`, [C, A])).rejects.toThrow();
  });
});

describe('sharing a folder', () => {
  it('only friends can be invited; the invitee sees nothing until they accept', async () => {
    await seedTrip();
    await expect(call(A, `select public.invite_to_folder($1, $2)`, [id(1), [C]])).rejects.toThrow(/only invite friends/);
    await befriend(A, B, 'bea', 'amy');
    await call(A, `select public.invite_to_folder($1, $2)`, [id(1), [B]]);
    expect(await q(B, `select id from public.folders where id = $1`, [id(1)])).toEqual([]);
    const [inv] = await q(B, `select invite_id, folder_name from public.my_invites()`);
    expect(inv.folder_name).toBe('trip');
    await call(B, `select public.respond_folder_invite($1, true)`, [inv.invite_id]);
    // B now sees the folder, its sub-folder, notes, bubbles, dates and the picture row
    expect((await q(B, `select name from public.folders where owner_id = $1 order by name`, [A])).map((r) => r.name)).toEqual(['days', 'trip']);
    expect(await q(B, `select count(*)::int as n from public.entries`)).toEqual([{ n: 3 }]);
    expect(await q(B, `select count(*)::int as n from public.note_dates`)).toEqual([{ n: 1 }]);
    expect(await q(B, `select count(*)::int as n from public.media`)).toEqual([{ n: 1 }]);
    // but still nothing else of A's (main folder etc.)
    expect(await q(B, `select id from public.folders where owner_id = $1 and is_main`, [A])).toEqual([]);
    expect(await q(B, `select is_shared from public.folders where id = $1`, [id(1)])).toEqual([{ is_shared: true }]);
    // A is told
    expect((await q(A, `select title from public.notifications where kind = 'invite'`))[0].title).toBe('Joined “trip”');
    // C still sees nothing
    expect(await q(C, `select id from public.folders where owner_id <> $1`, [C])).toEqual([]);
  });

  it('a clashing name shows as "name group" for the newcomer; each can rename it for themselves', async () => {
    await seedTrip();
    await as(db, B, (tx) => applyBatch(tx, [{ t: 'folders', op: 'insert', row: { id: id(30), owner_id: B, parent_folder_id: null, name: 'trip', created_at: ts() } }]));
    await share();
    expect(await q(B, `select display_name from public.folder_members where folder_id = $1 and user_id = $2`, [id(1), B])).toEqual([{ display_name: 'trip group' }]);
    await call(B, `select public.set_my_folder_name($1, 'Amy trip')`, [id(1)]);
    expect(await q(B, `select display_name from public.folder_members where folder_id = $1 and user_id = $2`, [id(1), B])).toEqual([{ display_name: 'Amy trip' }]);
    expect(await q(A, `select name from public.folders where id = $1`, [id(1)])).toEqual([{ name: 'trip' }]);
    await expect(call(B, `select public.set_my_folder_name($1, 'trip')`, [id(1)])).rejects.toThrow(/already have/);
    // a member can't rename or delete the shared folder itself
    await expect(as(db, B, (tx) => applyBatch(tx, [{ t: 'folders', op: 'update', row: { id: id(1), name: 'mine' } }]))).rejects.toThrow(/can't change/);
    expect(await q(A, `select name from public.folders where id = $1`, [id(1)])).toEqual([{ name: 'trip' }]);
    await expect(as(db, B, (tx) => applyBatch(tx, [{ t: 'folders', op: 'delete', id: id(1) }]))).rejects.toThrow(/can't delete/);
    expect(await q(A, `select count(*)::int as n from public.folders where id = $1`, [id(1)])).toEqual([{ n: 1 }]);
  });

  it('members add, edit and delete by default; the owner can switch each off', async () => {
    await seedTrip();
    await share();
    await as(db, B, (tx) =>
      applyBatch(tx, [{ t: 'entries', op: 'insert', row: { id: id(40), version_id: id(4), author_id: B, side: 'right', type: 'text', body: 'from bea', created_at: ts() } }]),
    );
    await as(db, B, (tx) => applyBatch(tx, [{ t: 'entries', op: 'update', row: { id: id(5), body: 'edited by bea' } }]));
    expect(await q(A, `select body from public.entries where id = $1`, [id(5)])).toEqual([{ body: 'edited by bea' }]);
    // B can't change the permissions; A can
    await expect(call(B, `select public.set_member_permissions($1, $2, false, false, false, false)`, [id(1), B])).rejects.toThrow();
    await call(A, `select public.set_member_permissions($1, $2, false, false, false, false)`, [id(1), B]);
    await expect(
      as(db, B, (tx) => applyBatch(tx, [{ t: 'entries', op: 'insert', row: { id: id(41), version_id: id(4), author_id: B, type: 'text', body: 'x', created_at: ts() } }])),
    ).rejects.toThrow();
    await expect(as(db, B, (tx) => applyBatch(tx, [{ t: 'entries', op: 'update', row: { id: id(5), body: 'nope' } }]))).rejects.toThrow(/can't change/);
    await expect(as(db, B, (tx) => applyBatch(tx, [{ t: 'entries', op: 'delete', id: id(6) }]))).rejects.toThrow(/can't delete/);
    expect(await q(A, `select body from public.entries where id in ($1, $2) order by body`, [id(5), id(6)])).toEqual([{ body: 'Pack' }, { body: 'edited by bea' }]);
    // B can still read
    expect(await q(B, `select count(*)::int as n from public.entries`)).toEqual([{ n: 4 }]);
    // a member can't invite unless allowed
    await befriend(B, C, 'cal', 'bea');
    await expect(call(B, `select public.invite_to_folder($1, $2)`, [id(1), [C]])).rejects.toThrow(/can't invite/);
  });

  it("nothing can be moved out of a share (the others would lose it); bubbles stay in their note", async () => {
    await seedTrip();
    await share();
    const bMain = (await q(B, `select id from public.folders where owner_id = $1 and is_main`, [B]))[0].id;
    await expect(as(db, B, (tx) => applyBatch(tx, [{ t: 'folders', op: 'update', row: { id: id(2), parent_folder_id: bMain } }]))).rejects.toThrow(/moved out/);
    await expect(as(db, B, (tx) => applyBatch(tx, [{ t: 'notes', op: 'update', row: { id: id(3), folder_id: bMain } }]))).rejects.toThrow(/moved out/);
    const bVersion = (await q(B, `select v.id from public.note_versions v join public.notes n on n.id = v.note_id where n.folder_id = $1`, [bMain]))[0].id;
    await expect(as(db, B, (tx) => applyBatch(tx, [{ t: 'entries', op: 'update', row: { id: id(5), version_id: bVersion } }]))).rejects.toThrow(/can't be moved/);
    // moving something of B's into the share is fine (it becomes shared)
    await as(db, B, (tx) =>
      applyBatch(tx, [
        { t: 'folders', op: 'insert', row: { id: id(42), owner_id: B, parent_folder_id: null, name: 'ideas', created_at: ts() } },
      ]),
    );
    await as(db, B, (tx) => applyBatch(tx, [{ t: 'folders', op: 'update', row: { id: id(42), parent_folder_id: id(1) } }]));
    expect(await q(A, `select name from public.folders where id = $1`, [id(42)])).toEqual([{ name: 'ideas' }]);
  });

  it("someone else's things can't be carried to new eyes, and authorship can't be faked", async () => {
    await seedTrip();
    await share();
    // B shares a folder of their own with C
    await befriend(B, C, 'cal', 'bea');
    await as(db, B, (tx) => applyBatch(tx, [{ t: 'folders', op: 'insert', row: { id: id(80), owner_id: B, parent_folder_id: null, name: 'bc', created_at: ts() } }]));
    await call(B, `select public.invite_to_folder($1, $2)`, [id(80), [C]]);
    const [inv] = await q(C, `select invite_id from public.my_invites()`);
    await call(C, `select public.respond_folder_invite($1, true)`, [inv.invite_id]);
    // B can't move A's sub-folder or note into the folder C sees
    await expect(as(db, B, (tx) => applyBatch(tx, [{ t: 'folders', op: 'update', row: { id: id(2), parent_folder_id: id(80) } }]))).rejects.toThrow(/moved/);
    await expect(as(db, B, (tx) => applyBatch(tx, [{ t: 'notes', op: 'update', row: { id: id(3), folder_id: id(80) } }]))).rejects.toThrow();
    expect(await q(C, `select count(*)::int as n from public.notes where id = $1`, [id(3)])).toEqual([{ n: 0 }]);
    // nor pretend A wrote something, or take over A's bubble
    await expect(as(db, B, (tx) => applyBatch(tx, [{ t: 'entries', op: 'update', row: { id: id(5), author_id: B } }]))).rejects.toThrow();
    await expect(
      as(db, B, (tx) => applyBatch(tx, [{ t: 'entries', op: 'insert', row: { id: id(81), version_id: id(4), author_id: A, type: 'text', body: 'fake', created_at: ts() } }])),
    ).rejects.toThrow();
  });

  it('note titles in a shared folder are unique in it and may match folder names', async () => {
    await seedTrip();
    await share();
    await as(db, B, (tx) =>
      applyBatch(tx, [{ t: 'notes', op: 'insert', row: { id: id(43), folder_id: id(1), author_id: B, type: 'chat', title: 'days', is_central: false, created_at: ts() } }]),
    );
    await expect(
      as(db, B, (tx) => applyBatch(tx, [{ t: 'notes', op: 'insert', row: { id: id(44), folder_id: id(1), author_id: B, type: 'chat', title: 'Plan', is_central: false, created_at: ts() } }])),
    ).rejects.toThrow(/already exists/);
  });

  it('only one person edits a bubble at a time; the lock lapses after 2 idle minutes', async () => {
    await seedTrip();
    await share();
    expect((await q(A, `select public.acquire_edit_lock($1) as r`, [id(5)]))[0].r).toEqual({ ok: true });
    expect((await q(B, `select public.acquire_edit_lock($1) as r`, [id(5)]))[0].r).toEqual({ ok: false, holder: 'amy' });
    await db.query(`update public.edit_locks set last_activity_at = now() - interval '3 minutes'`);
    expect((await q(B, `select public.acquire_edit_lock($1) as r`, [id(5)]))[0].r).toEqual({ ok: true });
    await call(B, `select public.release_edit_lock($1)`, [id(5)]);
    expect((await q(A, `select public.acquire_edit_lock($1) as r`, [id(5)]))[0].r).toEqual({ ok: true });
    // C can't take locks on A's bubbles
    expect((await q(C, `select public.acquire_edit_lock($1) as r`, [id(5)]))[0].r.ok).toBe(false);
  });

  it('every edit is kept as history anyone in the folder can see; the newest edit shows', async () => {
    await seedTrip();
    await share();
    await as(db, A, (tx) => applyBatch(tx, [{ t: 'entries', op: 'update', row: { id: id(5), body: 'amy changed it', edited_at: ts() } }]));
    await as(db, B, (tx) => applyBatch(tx, [{ t: 'entries', op: 'update', row: { id: id(5), body: 'bea changed it', edited_at: ts() } }]));
    expect(await q(A, `select body, edited_by from public.entries where id = $1`, [id(5)])).toEqual([{ body: 'bea changed it', edited_by: B }]);
    expect(await q(B, `select body, written_by from public.entry_edits where entry_id = $1 order by created_at`, [id(5)])).toEqual([
      { body: `see ⟦n:${id(3)}|plan⟧`, written_by: A },
      { body: 'amy changed it', written_by: A },
    ]);
    // only one bubble, no copies
    expect(await q(A, `select count(*)::int as n from public.entries where version_id = $1 and type = 'text'`, [id(4)])).toEqual([{ n: 1 }]);
    // nobody can write history or fake who edited
    await expect(call(B, `insert into public.entry_edits (entry_id, body, written_at) values ($1, 'x', now())`, [id(5)])).rejects.toThrow();
    await as(db, B, (tx) => applyBatch(tx, [{ t: 'entries', op: 'update', row: { id: id(5), edited_by: A } }]));
    expect(await q(A, `select edited_by from public.entries where id = $1`, [id(5)])).toEqual([{ edited_by: B }]);
    // strangers see none of it
    expect(await q(C, `select count(*)::int as n from public.entry_edits`)).toEqual([{ n: 0 }]);
  });

  it('when someone deletes your message you get a notice saying who (counting up), not pushed', async () => {
    await seedTrip();
    await share();
    await as(db, B, (tx) => applyBatch(tx, [{ t: 'entries', op: 'delete', id: id(5) }]));
    expect(await q(A, `select kind, title, pushed_at is not null as quiet from public.notifications where kind = 'deleted'`)).toEqual([
      { kind: 'deleted', title: 'bea deleted your message', quiet: true },
    ]);
    await as(db, B, (tx) => applyBatch(tx, [{ t: 'entries', op: 'delete', id: id(6) }]));
    expect((await q(A, `select title from public.notifications where kind = 'deleted'`))[0].title).toBe('bea deleted 2 of your messages');
    // once seen, it starts again from one
    await call(A, `update public.notifications set read_at = now()`);
    await as(db, B, (tx) => applyBatch(tx, [{ t: 'entries', op: 'delete', id: id(9) }]));
    expect((await q(A, `select title from public.notifications where kind = 'deleted'`))[0].title).toBe('bea deleted your message');
    // deleting your own messages tells nobody
    await as(db, B, (tx) => applyBatch(tx, [{ t: 'entries', op: 'insert', row: { id: id(90), version_id: id(4), author_id: B, side: 'right', type: 'text', body: 'mine', created_at: ts() } }]));
    await as(db, B, (tx) => applyBatch(tx, [{ t: 'entries', op: 'delete', id: id(90) }]));
    expect(await q(B, `select count(*)::int as n from public.notifications where kind = 'deleted'`)).toEqual([{ n: 0 }]);
  });
});

describe('leaving and removing', () => {
  it('a member who leaves keeps a full, independent copy; the folder stays with the others', async () => {
    await seedTrip();
    await share();
    // B made a sub-folder and a note inside the share
    await as(db, B, (tx) =>
      applyBatch(tx, [
        { t: 'folders', op: 'insert', row: { id: id(50), owner_id: B, parent_folder_id: id(1), name: 'bea stuff', created_at: ts() } },
      ]),
    );
    const [{ copy }] = await q(B, `select public.leave_folder($1) as copy`, [id(1)]);
    // the original is A's alone again, including what B made in it
    expect(await q(B, `select id from public.folders where owner_id = $1`, [A])).toEqual([]);
    expect(await q(A, `select owner_id from public.folders where id = $1`, [id(50)])).toEqual([{ owner_id: A }]);
    expect(await q(A, `select is_shared from public.folders where id = $1`, [id(1)])).toEqual([{ is_shared: false }]);
    // B's copy: folders, notes, versions, bubbles, list, date, picture row
    const names = (await q(B, `select name from public.folders where owner_id = $1 and not is_main order by name`, [B])).map((r) => r.name);
    expect(names).toEqual(['bea stuff', 'days', 'trip']);
    expect((await q(B, `select id from public.folders where name = 'trip' and owner_id = $1`, [B]))[0].id).toBe(copy);
    const bodies = (await q(B, `select e.body from public.entries e join public.note_versions v on v.id = e.version_id join public.notes n on n.id = v.note_id join public.folders f on f.id = n.folder_id where f.owner_id = $1 and not n.is_central order by e.created_at`, [B])).map((r) => r.body);
    expect(bodies).toHaveLength(3);
    // the link inside the bubble now points at the copy of "plan"
    const newPlan = (await q(B, `select n.id from public.notes n where n.folder_id = $1 and n.title = 'plan'`, [copy]))[0].id;
    expect(bodies[0]).toBe(`see ⟦n:${newPlan}|plan⟧`);
    expect(await q(B, `select text from public.entry_items`)).toEqual([{ text: 'socks' }]);
    expect(await q(B, `select start_date::text, reminder from public.note_dates`)).toEqual([{ start_date: '2026-12-25', reminder: true }]);
    // the picture is now B's, waiting for its file to be copied from A's
    expect(await q(B, `select uploader_id, status, copy_of from public.media`)).toEqual([{ uploader_id: B, status: 'pending', copy_of: id(10) }]);
    // A is told; A's data is untouched
    expect((await q(A, `select title from public.notifications where title like 'Left%'`))[0].title).toBe('Left “trip”');
    expect(await q(A, `select count(*)::int as n from public.entries e join public.note_versions v on v.id = e.version_id where v.note_id = $1`, [id(3)])).toEqual([{ n: 3 }]);
  });

  it('the owner can remove someone (they keep a copy) or stop sharing; the owner can’t "leave"', async () => {
    await seedTrip();
    await share();
    await expect(call(A, `select public.leave_folder($1)`, [id(1)])).rejects.toThrow(/only leave/);
    await expect(call(B, `select public.remove_member($1, $2)`, [id(1), A])).rejects.toThrow(/owner/);
    await call(A, `select public.remove_member($1, $2)`, [id(1), B]);
    expect(await q(B, `select id from public.folders where id = $1`, [id(1)])).toEqual([]);
    expect((await q(B, `select name from public.folders where owner_id = $1 and parent_folder_id is null and not is_main`, [B]))[0].name).toBe('trip');
    expect((await q(B, `select title from public.notifications where title like 'Removed%'`))[0].title).toBe('Removed from “trip”');
  });

  it('nobody can mark rows as copies themselves (that would let them copy files they can’t see)', async () => {
    await seedTrip();
    await expect(
      as(db, C, async (tx) => {
        const cMain = (await rows(tx, `select id from public.folders where owner_id = $1 and is_main`, [C]))[0].id;
        const v = (await rows(tx, `select v.id from public.note_versions v join public.notes n on n.id = v.note_id where n.folder_id = $1`, [cMain]))[0].id;
        await applyBatch(tx, [
          { t: 'entries', op: 'insert', row: { id: id(60), version_id: v, author_id: C, type: 'media', body: '', created_at: ts() } },
          { t: 'media', op: 'insert', row: { id: id(61), entry_id: id(60), uploader_id: C, type: 'image', mime: 'image/jpeg', original_name: 'x.jpg', size_bytes: 1, copy_of: id(10) } },
        ]);
      }),
    ).rejects.toThrow(/can't be set/);
  });
});

describe('the big rule: no one reaches another person’s data except through a folder they’re in', () => {
  it('C, a stranger, can read nothing of A’s or B’s in any table, even after A and B share', async () => {
    const tables = ['folders', 'folder_members', 'notes', 'note_versions', 'entries', 'entry_items', 'media', 'note_dates', 'whiteboards', 'saved_links', 'link_folders', 'friendships', 'folder_invites', 'edit_locks', 'notifications', 'push_subscriptions', 'settings', 'profiles', 'sync_deletions'];
    const counts = async () => {
      const out: Record<string, number> = {};
      for (const t of tables) out[t] = (await q(C, `select count(*)::int as n from public.${t}`))[0].n;
      return out;
    };
    const before = await counts();
    await seedTrip();
    await share();
    await call(A, `select public.acquire_edit_lock($1)`, [id(5)]);
    await as(db, A, (tx) => applyBatch(tx, [{ t: 'entries', op: 'delete', id: id(6) }]));
    // what C can see is exactly what C could see before A and B did anything
    expect(await counts()).toEqual(before);
    expect(await q(C, `select id from public.folders where owner_id <> $1`, [C])).toEqual([]);
    expect(await q(C, `select username from public.profiles where id <> $1`, [C])).toEqual([]);
    expect(await q(C, `select * from public.my_invites()`)).toEqual([]);
    expect(await q(C, `select * from public.my_friends()`)).toEqual([]);
  });

  it('C can’t write into the shared folder or join it without an invite', async () => {
    await seedTrip();
    await share();
    await expect(
      as(db, C, (tx) => applyBatch(tx, [{ t: 'entries', op: 'insert', row: { id: id(70), version_id: id(4), author_id: C, type: 'text', body: 'hi', created_at: ts() } }])),
    ).rejects.toThrow();
    await expect(call(C, `insert into public.folder_members (folder_id, user_id) values ($1, $2)`, [id(1), C])).rejects.toThrow();
    await expect(call(C, `select public.respond_folder_invite($1, true)`, [id(1)])).rejects.toThrow(/gone/);
    await as(db, C, (tx) => applyBatch(tx, [{ t: 'entries', op: 'update', row: { id: id(5), body: 'hacked' } }]));
    await as(db, C, (tx) => applyBatch(tx, [{ t: 'entries', op: 'delete', id: id(5) }]));
    expect(await q(A, `select body from public.entries where id = $1`, [id(5)])).toEqual([{ body: `see ⟦n:${id(3)}|plan⟧` }]);
    expect(await q(C, `select public.my_folder_ids() as ids`)).toEqual([{ ids: expect.not.arrayContaining([id(1)]) }]);
  });
});
