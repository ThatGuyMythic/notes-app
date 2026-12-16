// Secure folders and notes: the vault (PIN tries limited by the server) and the rules for
// locked things (sealed text only, no sharing, history wiped when sealing).
import { beforeEach, describe, expect, it } from 'vitest';
import { applyBatch, as, freshDb, rows, signUp, type Db } from './harness';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ts = () => new Date().toISOString();
const S = (s: string) => s.padEnd(24, '.'); // vault values must look real (16+ chars)
const sealed = (s: string) => `kitt1:${Buffer.from(s).toString('base64')}`;

let db: Db;
const q = (user: string, sql: string, params: unknown[] = []) => as(db, user, async (tx) => (await tx.query<any>(sql, params)).rows);

async function makeVault(user = A) {
  await q(user, `select public.vault_create($1, $2, $3, $4, $5, $6, $7)`, [S('salt'), S('pin-proof'), S('server-half'), S('wrapped'), S('rsalt'), S('recovery-proof'), S('rwrapped')]);
}
const unlock = async (proof: string, user = A) => (await q(user, `select public.vault_unlock($1) as r`, [S(proof)]))[0].r;

/** A's folder "diary" with a note "day 1": a message, a checklist with an item. */
async function seed() {
  await as(db, A, (tx) =>
    applyBatch(tx, [
      { t: 'folders', op: 'insert', row: { id: id(1), owner_id: A, parent_folder_id: null, name: 'diary', created_at: ts() } },
      { t: 'notes', op: 'insert', row: { id: id(2), folder_id: id(1), author_id: A, type: 'chat', title: 'day 1', is_central: false, created_at: ts() } },
      { t: 'note_versions', op: 'insert', row: { id: id(3), note_id: id(2), version_number: 1, is_current: true, created_at: ts() } },
      { t: 'entries', op: 'insert', row: { id: id(4), version_id: id(3), author_id: A, side: 'right', type: 'text', body: 'secret thing', created_at: ts() } },
      { t: 'entries', op: 'insert', row: { id: id(5), version_id: id(3), author_id: A, side: 'right', type: 'checklist', body: 'list', created_at: ts() } },
      { t: 'entry_items', op: 'insert', row: { id: id(6), entry_id: id(5), text: 'item', position: 0 } },
    ]),
  );
}
/** Seals the note's contents and locks it, as the app does. */
async function lockNote() {
  await as(db, A, (tx) =>
    applyBatch(tx, [
      { t: 'entries', op: 'update', row: { id: id(4), body: sealed('secret thing') } },
      { t: 'entries', op: 'update', row: { id: id(5), body: sealed('list') } },
      { t: 'entry_items', op: 'update', row: { id: id(6), text: sealed('item') } },
      { t: 'notes', op: 'update', row: { id: id(2), locked: true } },
    ]),
  );
}

beforeEach(async () => {
  db = await freshDb();
  await signUp(db, A, 'amy');
  await signUp(db, B, 'bea');
});

describe('the vault', () => {
  it('gives back its half of the key only for the right PIN', async () => {
    expect((await q(A, `select public.vault_status() as s`))[0].s).toMatchObject({ exists: false });
    await makeVault();
    expect((await q(A, `select public.vault_status() as s`))[0].s).toMatchObject({ exists: true, failed: 0, wait_seconds: 0 });
    expect(await unlock('pin-proof')).toEqual({ ok: true, server_half: S('server-half') });
    expect(await unlock('nope')).toMatchObject({ ok: false, tries_left: 4 });
    await expect(q(A, `select public.vault_create($1, $2, $3, $4, $5, $6, $7)`, [S('a'), S('b'), S('c'), S('d'), S('e'), S('f'), S('g')])).rejects.toThrow(/already/);
  });

  it('waits longer and longer after 5 wrong tries, even with the right PIN', async () => {
    await makeVault();
    for (let i = 0; i < 4; i++) expect((await unlock('wrong')).wait_seconds).toBe(0);
    expect(await unlock('wrong')).toMatchObject({ ok: false, wait_seconds: 30 });
    const r = await unlock('pin-proof');
    expect(r.ok).toBe(false);
    expect(r.wait_seconds).toBeGreaterThan(20);
    expect(r.server_half).toBeUndefined();
    // once the wait is over, the right PIN works and the count starts again
    await rows(db, `update private.vault_secrets set wait_until = now() - interval '1 second'`);
    expect((await unlock('pin-proof')).ok).toBe(true);
    expect((await q(A, `select public.vault_status() as s`))[0].s.failed).toBe(0);
    // the next waits grow
    await rows(db, `update private.vault_secrets set failed = 9`);
    expect((await unlock('wrong')).wait_seconds).toBe(4 * 3600);
  });

  it('nobody sees the proofs or the server half, and nobody else sees my vault', async () => {
    await makeVault();
    await expect(q(A, `select * from private.vault_secrets`)).rejects.toThrow(/permission/);
    await expect(q(B, `select * from private.vault_secrets`)).rejects.toThrow(/permission/);
    expect(await q(A, `select user_id from public.vaults`)).toHaveLength(1);
    expect(await q(B, `select user_id from public.vaults`)).toHaveLength(0);
    await expect(q(A, `update public.vaults set wrapped_key = 'x'`)).rejects.toThrow(/permission/);
    await expect(q(A, `select private.vault_try('x', 'pin')`)).rejects.toThrow(/permission/);
    // another person's wrong tries don't count against mine
    expect((await unlock('pin-proof', B)).error).toMatch(/No PIN/);
  });

  it('changes the PIN with the current PIN, or with the recovery code (which is then replaced)', async () => {
    await makeVault();
    const change = (proof: string, how: string, extra: string[] = [null, null, null] as any) =>
      q(A, `select public.vault_change_pin($1, $2, $3, $4, $5, $6, $7, $8, $9) as r`, [S(proof), how, S('salt2'), S('pin2'), S('half2'), S('wrapped2'), ...extra]);
    expect((await change('wrong', 'pin'))[0].r.ok).toBe(false);
    expect((await change('pin-proof', 'pin'))[0].r.ok).toBe(true);
    expect(await unlock('pin2')).toEqual({ ok: true, server_half: S('half2') });
    expect((await unlock('pin-proof')).ok).toBe(false);
    // forgot it: the recovery code sets a new PIN and a new recovery code
    const r = await change('recovery-proof', 'recovery', [S('rsalt2'), S('recovery2'), S('rwrapped2')]);
    expect(r[0].r.ok).toBe(true);
    expect((await q(A, `select wrapped_key_recovery from public.vaults`))[0].wrapped_key_recovery).toBe(S('rwrapped2'));
    expect((await change('recovery-proof', 'recovery', [S('rsalt3'), S('recovery3'), S('rwrapped3')]))[0].r.ok).toBe(false); // used up
  });
});

describe('locked notes', () => {
  it('only takes sealed text once locked, and wipes readable edit history when sealing', async () => {
    await seed();
    await as(db, A, (tx) => applyBatch(tx, [{ t: 'entries', op: 'update', row: { id: id(4), body: 'secret thing!' } }]));
    expect(await rows(db, `select body from public.entry_edits where entry_id = $1`, [id(4)])).toEqual([{ body: 'secret thing' }]);
    // can't lock before the text is sealed
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'notes', op: 'update', row: { id: id(2), locked: true } }]))).rejects.toThrow(/Seal the messages first/);
    await lockNote();
    expect(await rows(db, `select * from public.entry_edits where entry_id = $1`, [id(4)])).toEqual([]);
    expect((await rows(db, `select locked from public.notes where id = $1`, [id(2)]))[0].locked).toBe(true);
    // plain text can't get in any more
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'entries', op: 'update', row: { id: id(4), body: 'oops' } }]))).rejects.toThrow(/locked/);
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'entry_items', op: 'insert', row: { id: id(7), entry_id: id(5), text: 'plain', position: 1 } }]))).rejects.toThrow(/locked/);
    await expect(
      as(db, A, (tx) => applyBatch(tx, [{ t: 'entries', op: 'insert', row: { id: id(8), version_id: id(3), author_id: A, side: 'right', type: 'text', body: 'plain', created_at: ts() } }])),
    ).rejects.toThrow(/locked/);
    // sealed text is fine, and edits of sealed text keep (sealed) history
    await as(db, A, (tx) => applyBatch(tx, [{ t: 'entries', op: 'update', row: { id: id(4), body: sealed('v2') } }]));
    expect(await rows(db, `select body from public.entry_edits where entry_id = $1`, [id(4)])).toEqual([{ body: sealed('secret thing') }]);
    // photos in a locked note must be sealed (encrypted files, sealed caption, no preview picture)
    const photo = (n: number, extra: Record<string, unknown>) => ({
      t: 'media', op: 'insert',
      row: { id: id(n), entry_id: id(9), uploader_id: A, type: 'image', mime: 'image/jpeg', original_name: 'x.jpg', size_bytes: 10, status: 'ready', created_at: ts(), ...extra },
    });
    const mediaEntry = { t: 'entries', op: 'insert', row: { id: id(9), version_id: id(3), author_id: A, side: 'right', type: 'media', body: '', created_at: ts() } };
    await expect(as(db, A, (tx) => applyBatch(tx, [mediaEntry, photo(10, {})]))).rejects.toThrow(/locked/);
    await expect(as(db, A, (tx) => applyBatch(tx, [mediaEntry, photo(10, { sealed: true, placeholder: 'data:image/png;base64,xx' })]))).rejects.toThrow(/locked/);
    await as(db, A, (tx) => applyBatch(tx, [mediaEntry, photo(10, { sealed: true })]));
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'media', op: 'update', row: { id: id(10), sealed: false } }]))).rejects.toThrow(/stays locked/);
  });

  it("a note with photos from before locking can't be locked; with sealed ones it can", async () => {
    await seed();
    await as(db, A, (tx) =>
      applyBatch(tx, [
        { t: 'entries', op: 'insert', row: { id: id(9), version_id: id(3), author_id: A, side: 'right', type: 'media', body: '', created_at: ts() } },
        { t: 'media', op: 'insert', row: { id: id(10), entry_id: id(9), uploader_id: A, type: 'image', mime: 'image/jpeg', original_name: 'x.jpg', size_bytes: 10, status: 'ready', created_at: ts() } },
      ]),
    );
    await expect(lockNote()).rejects.toThrow(/added before locking/);
    await rows(db, `update public.media set sealed = true where id = $1`, [id(10)]);
    await lockNote();
  });

  it('unlocks: the note first, then its text opened again', async () => {
    await seed();
    await lockNote();
    await as(db, A, (tx) =>
      applyBatch(tx, [
        { t: 'notes', op: 'update', row: { id: id(2), locked: false } },
        { t: 'entries', op: 'update', row: { id: id(4), body: 'secret thing' } },
      ]),
    );
    expect(await rows(db, `select * from public.entry_edits where entry_id = $1`, [id(4)])).toEqual([]);
  });

  it('a folder locks once everything in it is locked; new things in it lock themselves', async () => {
    await seed();
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'folders', op: 'update', row: { id: id(1), locked: true } }]))).rejects.toThrow(/Lock everything inside/);
    await lockNote();
    // its central note is empty: lock it with the folder
    const central = (await rows(db, `select id from public.notes where folder_id = $1 and is_central`, [id(1)]))[0].id;
    await as(db, A, (tx) =>
      applyBatch(tx, [
        { t: 'notes', op: 'update', row: { id: central, locked: true } },
        { t: 'folders', op: 'update', row: { id: id(1), locked: true } },
      ]),
    );
    await as(db, A, (tx) =>
      applyBatch(tx, [
        { t: 'folders', op: 'insert', row: { id: id(20), owner_id: A, parent_folder_id: id(1), name: 'inner', created_at: ts() } },
        { t: 'notes', op: 'insert', row: { id: id(21), folder_id: id(1), author_id: A, type: 'chat', title: 'day 2', is_central: false, created_at: ts() } },
      ]),
    );
    expect(await rows(db, `select locked from public.folders where id = $1`, [id(20)])).toEqual([{ locked: true }]);
    expect(await rows(db, `select locked from public.notes where folder_id = $1`, [id(20)])).toEqual([{ locked: true }]);
    expect(await rows(db, `select locked from public.notes where id = $1`, [id(21)])).toEqual([{ locked: true }]);
    // a note in it can't be unlocked on its own
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'notes', op: 'update', row: { id: id(21), locked: false } }]))).rejects.toThrow(/locked folder/);
  });

  it("the main folder and shared folders can't be locked, and a locked folder can't be shared", async () => {
    const main = (await rows(db, `select id from public.folders where owner_id = $1 and is_main`, [A]))[0].id;
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'folders', op: 'update', row: { id: main, locked: true } }]))).rejects.toThrow(/main folder/);
    await seed();
    await lockNote();
    const central = (await rows(db, `select id from public.notes where folder_id = $1 and is_central`, [id(1)]))[0].id;
    await as(db, A, (tx) => applyBatch(tx, [{ t: 'notes', op: 'update', row: { id: central, locked: true } }, { t: 'folders', op: 'update', row: { id: id(1), locked: true } }]));
    await expect(rows(db, `insert into public.folder_members (folder_id, user_id, role) values ($1, $2, 'member')`, [id(1), B])).rejects.toThrow(/can't be shared/);
  });

  it('a whiteboard in a locked note keeps only its sealed drawing', async () => {
    await as(db, A, (tx) =>
      applyBatch(tx, [
        { t: 'folders', op: 'insert', row: { id: id(1), owner_id: A, parent_folder_id: null, name: 'art', created_at: ts() } },
        { t: 'notes', op: 'insert', row: { id: id(2), folder_id: id(1), author_id: A, type: 'whiteboard', title: 'sketch', is_central: false, locked: true, created_at: ts() } },
      ]),
    );
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'whiteboards', op: 'insert', row: { note_id: id(2), scene_json: { elements: [] }, search_text: 'hello' } }]))).rejects.toThrow(/locked/);
    await as(db, A, (tx) => applyBatch(tx, [{ t: 'whiteboards', op: 'insert', row: { note_id: id(2), scene_json: { sealed: sealed('{}') }, search_text: '', preview_image: null } }]));
  });
});
