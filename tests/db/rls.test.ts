import { beforeEach, describe, expect, it } from 'vitest';
import { applyBatch, as, freshDb, rows, signUp, type Db } from './harness';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let db: Db;

async function mainOf(user: string) {
  return (await rows(db, `select id from public.folders where owner_id = $1 and is_main`, [user]))[0].id as string;
}
async function centralVersionOf(folderId: string) {
  return (
    await rows(
      db,
      `select v.id from public.note_versions v join public.notes n on n.id = v.note_id
       where n.folder_id = $1 and n.is_central`,
      [folderId],
    )
  )[0].id as string;
}

/** A creates folder "ideas" with a note "plan" and one entry, all in one batch. */
async function seedA() {
  const ts = new Date().toISOString();
  await as(db, A, (tx) =>
    applyBatch(tx, [
      { t: 'folders', op: 'insert', row: { id: id(1), owner_id: A, parent_folder_id: null, name: 'ideas', created_at: ts } },
      { t: 'notes', op: 'insert', row: { id: id(2), folder_id: id(1), author_id: A, type: 'chat', title: null, is_central: true, created_at: ts } },
      { t: 'note_versions', op: 'insert', row: { id: id(3), note_id: id(2), version_number: 1, is_current: true, created_at: ts } },
      { t: 'notes', op: 'insert', row: { id: id(4), folder_id: id(1), author_id: A, type: 'chat', title: 'plan', is_central: false, created_at: ts } },
      { t: 'note_versions', op: 'insert', row: { id: id(5), note_id: id(4), version_number: 1, is_current: true, created_at: ts } },
      { t: 'entries', op: 'insert', row: { id: id(6), version_id: id(5), author_id: A, side: 'right', type: 'checklist', body: 'groceries', created_at: ts } },
      { t: 'entry_items', op: 'insert', row: { id: id(7), entry_id: id(6), text: 'milk', done: false, position: 0 } },
    ]),
  );
}

beforeEach(async () => {
  db = await freshDb();
  await signUp(db, A, 'alice');
  await signUp(db, B, 'bob');
});

describe('signup', () => {
  it('creates profile, settings, main folder, its central note and v1', async () => {
    const main = await mainOf(A);
    expect(main).toBeTruthy();
    const central = await rows(db, `select * from public.notes where folder_id = $1`, [main]);
    expect(central).toHaveLength(1);
    expect(central[0].is_central).toBe(true);
    expect(await centralVersionOf(main)).toBeTruthy();
    expect(await rows(db, `select * from public.settings where user_id = $1`, [A])).toHaveLength(1);
    expect(await rows(db, `select * from public.folder_members where user_id = $1`, [A])).toHaveLength(1);
  });

  it('rejects a bad or duplicate username', async () => {
    await expect(signUp(db, id(90), 'Al')).rejects.toThrow(/Username/);
    await expect(signUp(db, id(91), 'ALICE')).rejects.toThrow();
  });
});

describe('row-level security: one user never reaches another user’s data', () => {
  beforeEach(seedA);

  it('B cannot read any of A’s rows in any table', async () => {
    await as(db, B, async (tx) => {
      const mine = await rows(tx, `select owner_id from public.folders`);
      expect(mine.every((r) => r.owner_id === B)).toBe(true);
      expect(await rows(tx, `select * from public.notes where folder_id = $1`, [id(1)])).toHaveLength(0);
      expect(await rows(tx, `select * from public.note_versions where id = $1`, [id(5)])).toHaveLength(0);
      expect(await rows(tx, `select * from public.entries where author_id = $1`, [A])).toHaveLength(0);
      expect(await rows(tx, `select * from public.entry_items`)).toHaveLength(0);
      expect(await rows(tx, `select * from public.settings where user_id = $1`, [A])).toHaveLength(0);
      expect(await rows(tx, `select * from public.folder_members where user_id = $1`, [A])).toHaveLength(0);
    });
  });

  it('A can read their own rows', async () => {
    await as(db, A, async (tx) => {
      expect(await rows(tx, `select * from public.folders`)).toHaveLength(2);
      expect(await rows(tx, `select * from public.entry_items`)).toHaveLength(1);
    });
  });

  it('B cannot update A’s rows (silently matches nothing)', async () => {
    await as(db, B, (tx) =>
      applyBatch(tx, [
        { t: 'folders', op: 'update', row: { id: id(1), name: 'hacked' } },
        { t: 'notes', op: 'update', row: { id: id(4), title: 'hacked' } },
        { t: 'entries', op: 'update', row: { id: id(6), body: 'hacked' } },
        { t: 'entry_items', op: 'update', row: { id: id(7), text: 'hacked' } },
        { t: 'settings', op: 'update', row: { user_id: A, prefs: { x: 1 } } },
      ]),
    );
    expect((await rows(db, `select name from public.folders where id = $1`, [id(1)]))[0].name).toBe('ideas');
    expect((await rows(db, `select title from public.notes where id = $1`, [id(4)]))[0].title).toBe('plan');
    expect((await rows(db, `select body from public.entries where id = $1`, [id(6)]))[0].body).toBe('groceries');
    expect((await rows(db, `select text from public.entry_items where id = $1`, [id(7)]))[0].text).toBe('milk');
    expect((await rows(db, `select prefs from public.settings where user_id = $1`, [A]))[0].prefs).toEqual({});
  });

  it('B cannot delete A’s rows', async () => {
    await as(db, B, (tx) =>
      applyBatch(tx, [
        { t: 'entry_items', op: 'delete', id: id(7) },
        { t: 'entries', op: 'delete', id: id(6) },
        { t: 'notes', op: 'delete', id: id(4) },
        { t: 'folders', op: 'delete', id: id(1) },
      ]),
    );
    expect(await rows(db, `select * from public.entry_items where id = $1`, [id(7)])).toHaveLength(1);
    expect(await rows(db, `select * from public.folders where id = $1`, [id(1)])).toHaveLength(1);
  });

  it('B cannot write into A’s folders, notes or versions', async () => {
    const ts = new Date().toISOString();
    await expect(
      as(db, B, (tx) =>
        applyBatch(tx, [{ t: 'notes', op: 'insert', row: { id: id(20), folder_id: id(1), author_id: B, title: 'x', is_central: false, created_at: ts } }]),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      as(db, B, (tx) =>
        applyBatch(tx, [{ t: 'entries', op: 'insert', row: { id: id(21), version_id: id(5), author_id: B, body: 'x', created_at: ts } }]),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      as(db, B, (tx) =>
        applyBatch(tx, [{ t: 'folders', op: 'insert', row: { id: id(22), owner_id: B, parent_folder_id: id(1), name: 'inside', created_at: ts } }]),
      ),
    ).rejects.toThrow(/row-level security/);
    await expect(
      as(db, B, (tx) => applyBatch(tx, [{ t: 'entry_items', op: 'insert', row: { id: id(23), entry_id: id(6), text: 'x' } }])),
    ).rejects.toThrow(/row-level security/);
    await expect(
      as(db, B, (tx) => applyBatch(tx, [{ t: 'note_versions', op: 'insert', row: { id: id(24), note_id: id(4), version_number: 2, is_current: false } }])),
    ).rejects.toThrow(/row-level security/);
  });

  it('B cannot create rows that claim to be A’s', async () => {
    const ts = new Date().toISOString();
    await expect(
      as(db, B, (tx) => applyBatch(tx, [{ t: 'folders', op: 'insert', row: { id: id(30), owner_id: A, name: 'fake', created_at: ts } }])),
    ).rejects.toThrow(/row-level security/);
    const bMain = await mainOf(B);
    const bv = await centralVersionOf(bMain);
    await expect(
      as(db, B, (tx) => applyBatch(tx, [{ t: 'entries', op: 'insert', row: { id: id(31), version_id: bv, author_id: A, body: 'x', created_at: ts } }])),
    ).rejects.toThrow(/row-level security/);
  });

  it('B cannot move their own note or entry into A’s space', async () => {
    const bMain = await mainOf(B);
    const ts = new Date().toISOString();
    await as(db, B, (tx) =>
      applyBatch(tx, [{ t: 'notes', op: 'insert', row: { id: id(40), folder_id: bMain, author_id: B, title: 'mine', is_central: false, created_at: ts } }]),
    );
    await expect(
      as(db, B, (tx) => applyBatch(tx, [{ t: 'notes', op: 'update', row: { id: id(40), folder_id: id(1) } }])),
    ).rejects.toThrow(/row-level security/);
  });

  it('B cannot read A’s deletion log', async () => {
    await as(db, A, (tx) => applyBatch(tx, [{ t: 'entries', op: 'delete', id: id(6) }]));
    await as(db, A, async (tx) => expect((await rows(tx, `select * from public.sync_deletions`)).length).toBeGreaterThan(0));
    await as(db, B, async (tx) => expect(await rows(tx, `select * from public.sync_deletions`)).toHaveLength(0));
  });

  it('B cannot write membership rows to get into A’s folder', async () => {
    await expect(
      as(db, B, (tx) => tx.query(`insert into public.folder_members (folder_id, user_id, role) values ($1, $2, 'member')`, [id(1), B])),
    ).rejects.toThrow();
  });

  it('a signed-out visitor sees nothing and cannot call apply_batch', async () => {
    await expect(as(db, null, (tx) => rows(tx, `select * from public.folders`))).rejects.toThrow(/permission denied/);
    await expect(as(db, null, (tx) => applyBatch(tx, []))).rejects.toThrow(/permission denied/);
  });
});

describe('protected records', () => {
  it('main folder can be renamed but not deleted or moved; a second main cannot be made', async () => {
    const main = await mainOf(A);
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'folders', op: 'delete', id: main }]))).rejects.toThrow(/main folder/);
    await as(db, A, (tx) => applyBatch(tx, [{ t: 'folders', op: 'update', row: { id: main, name: 'inbox' } }]));
    expect((await rows(db, `select name, is_main from public.folders where id = $1`, [main]))[0]).toMatchObject({ name: 'inbox', is_main: true });
    // the other person's main can't be renamed by A
    const bMain = await mainOf(B);
    await as(db, A, (tx) => applyBatch(tx, [{ t: 'folders', op: 'update', row: { id: bMain, name: 'hacked' } }])).catch(() => null);
    expect((await rows(db, `select name from public.folders where id = $1`, [bMain]))[0].name).toBe('main');
    await seedA();
    await expect(
      as(db, A, (tx) => applyBatch(tx, [{ t: 'folders', op: 'update', row: { id: main, parent_folder_id: id(1) } }])),
    ).rejects.toThrow(/main/);
    await expect(
      as(db, A, (tx) => applyBatch(tx, [{ t: 'folders', op: 'insert', row: { id: id(50), owner_id: A, name: 'main2', is_main: true, created_at: new Date().toISOString() } }])),
    ).rejects.toThrow(/created automatically/);
  });

  it('central note cannot be deleted or given a title; goes away with its folder', async () => {
    await seedA();
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'notes', op: 'delete', id: id(2) }]))).rejects.toThrow(/central note/);
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'notes', op: 'update', row: { id: id(2), title: 'x' } }]))).rejects.toThrow();
    await as(db, A, (tx) => applyBatch(tx, [{ t: 'folders', op: 'delete', id: id(1) }]));
    expect(await rows(db, `select * from public.notes where folder_id = $1`, [id(1)])).toHaveLength(0);
    expect(await rows(db, `select * from public.entry_items`)).toHaveLength(0);
  });

  it('a folder cannot move into itself or its sub-folders', async () => {
    await seedA();
    const ts = new Date().toISOString();
    await as(db, A, (tx) => applyBatch(tx, [{ t: 'folders', op: 'insert', row: { id: id(60), owner_id: A, parent_folder_id: id(1), name: 'sub', created_at: ts } }]));
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'folders', op: 'update', row: { id: id(1), parent_folder_id: id(60) } }]))).rejects.toThrow(/into itself/);
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'folders', op: 'update', row: { id: id(1), parent_folder_id: id(1) } }]))).rejects.toThrow();
  });

  it('server fills in a missing central note and v1', async () => {
    const ts = new Date().toISOString();
    await as(db, A, (tx) =>
      applyBatch(tx, [
        { t: 'folders', op: 'insert', row: { id: id(70), owner_id: A, name: 'bare', created_at: ts } },
        { t: 'notes', op: 'insert', row: { id: id(71), folder_id: id(70), author_id: A, title: 'n', is_central: false, created_at: ts } },
      ]),
    );
    expect(await rows(db, `select * from public.notes where folder_id = $1 and is_central`, [id(70)])).toHaveLength(1);
    expect(await rows(db, `select * from public.note_versions where note_id = $1`, [id(71)])).toHaveLength(1);
  });

  it('a retried batch is harmless', async () => {
    await seedA();
    await seedA();
    expect(await rows(db, `select * from public.entries`)).toHaveLength(1);
  });
});

describe('naming rules on the server', () => {
  beforeEach(seedA);
  const ts = () => new Date().toISOString();
  const folder = (n: number, name: string, parent: string | null = null) => ({
    t: 'folders', op: 'insert', row: { id: id(n), owner_id: A, parent_folder_id: parent, name, created_at: ts() },
  });
  const note = (n: number, folderId: string, title: string) => ({
    t: 'notes', op: 'insert', row: { id: id(n), folder_id: folderId, author_id: A, title, is_central: false, created_at: ts() },
  });

  it('folder names are unique at any depth, ignoring case', async () => {
    await expect(as(db, A, (tx) => applyBatch(tx, [folder(80, 'IDEAS', id(1))]))).rejects.toThrow(/already exists/);
  });
  it('folder names cannot equal a note title and vice versa', async () => {
    await expect(as(db, A, (tx) => applyBatch(tx, [folder(81, 'Plan')]))).rejects.toThrow(/note title/);
    await expect(as(db, A, (tx) => applyBatch(tx, [note(82, id(1), 'ideas')]))).rejects.toThrow(/folder name/);
  });
  it('note titles may repeat in different folders but not in one folder', async () => {
    const main = await mainOf(A);
    await as(db, A, (tx) => applyBatch(tx, [note(83, main, 'plan')]));
    await expect(as(db, A, (tx) => applyBatch(tx, [note(84, id(1), 'PLAN')]))).rejects.toThrow(/already exists/);
  });
  it('reserved words and forbidden characters are rejected', async () => {
    for (const bad of ['pin', 'Undo', 'central', 'a *b', 'a ~b', 'a #b', '#x', '*x', '~x', '@x', '+x', ' x', '']) {
      await expect(as(db, A, (tx) => applyBatch(tx, [folder(85, bad)]))).rejects.toThrow(/NAMING/);
    }
  });
  it('rename is checked too', async () => {
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'folders', op: 'update', row: { id: id(1), name: 'plan' } }]))).rejects.toThrow(/NAMING/);
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'notes', op: 'update', row: { id: id(4), title: 'main' } }]))).rejects.toThrow(/NAMING/);
  });
  it('two users may use the same names', async () => {
    await as(db, B, (tx) => applyBatch(tx, [{ t: 'folders', op: 'insert', row: { id: id(86), owner_id: B, name: 'ideas', created_at: ts() } }]));
  });
});

describe('media rows (stage 2)', () => {
  beforeEach(seedA);
  const media = (n: number, entry: string, uploader: string, extra: Record<string, unknown> = {}) => ({
    t: 'media', op: 'insert',
    row: {
      id: id(n), entry_id: entry, uploader_id: uploader, type: 'image', mime: 'image/jpeg', original_name: 'original.jpg',
      size_bytes: 1000, display_bytes: 300, display: { thumb: { w: 10, h: 10, files: { webp: { name: 'thumb.webp', bytes: 100 }, avif: { name: 'thumb.avif', bytes: 200 } } } },
      created_at: new Date().toISOString(), ...extra,
    },
  });

  it('follow the bubble: only people who can see the bubble see its media', async () => {
    await as(db, A, (tx) => applyBatch(tx, [media(100, id(6), A)]));
    await as(db, A, async (tx) => expect(await rows(tx, 'select * from public.media')).toHaveLength(1));
    await as(db, B, async (tx) => expect(await rows(tx, 'select * from public.media')).toHaveLength(0));
  });

  it('B cannot attach media to A’s bubble, or claim A uploaded it', async () => {
    await expect(as(db, B, (tx) => applyBatch(tx, [media(101, id(6), B)]))).rejects.toThrow(/row-level security/);
    const bMain = await mainOf(B);
    const bv = await centralVersionOf(bMain);
    const ts = new Date().toISOString();
    await as(db, B, (tx) => applyBatch(tx, [{ t: 'entries', op: 'insert', row: { id: id(102), version_id: bv, author_id: B, type: 'media', body: '', created_at: ts } }]));
    await expect(as(db, B, (tx) => applyBatch(tx, [media(103, id(102), A)]))).rejects.toThrow(/row-level security/);
  });

  it('B cannot change or delete A’s media', async () => {
    await as(db, A, (tx) => applyBatch(tx, [media(104, id(6), A)]));
    await as(db, B, (tx) => applyBatch(tx, [
      { t: 'media', op: 'update', row: { id: id(104), caption: 'hacked' } },
      { t: 'media', op: 'delete', id: id(104) },
    ]));
    expect((await rows(db, 'select caption from public.media where id = $1', [id(104)]))[0].caption).toBeNull();
  });

  it('file names must be plain and the uploader cannot be changed', async () => {
    await expect(as(db, A, (tx) => applyBatch(tx, [media(105, id(6), A, { original_name: '../x' })]))).rejects.toThrow();
    await as(db, A, (tx) => applyBatch(tx, [media(106, id(6), A)]));
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'media', op: 'update', row: { id: id(106), uploader_id: B } }]))).rejects.toThrow();
  });

  it('deleting the bubble queues every file for removal, and nobody but the server can read that list', async () => {
    await as(db, A, (tx) => applyBatch(tx, [media(107, id(6), A)]));
    await as(db, A, (tx) => applyBatch(tx, [{ t: 'entries', op: 'delete', id: id(6) }]));
    expect(await rows(db, 'select * from public.media')).toHaveLength(0);
    const g = await rows(db, 'select names from public.media_garbage where media_id = $1', [id(107)]);
    expect([...g[0].names].sort()).toEqual(['original.jpg', 'thumb.avif', 'thumb.webp']);
    await expect(as(db, A, (tx) => rows(tx, 'select * from public.media_garbage'))).rejects.toThrow(/permission denied/);
  });

  it('my_storage counts only my own uploads', async () => {
    await as(db, A, (tx) => applyBatch(tx, [media(108, id(6), A)]));
    const a = await as(db, A, (tx) => rows(tx, 'select * from public.my_storage()'));
    expect(Number(a[0].originals)).toBe(1000);
    expect(Number(a[0].display)).toBe(300);
    expect(Number(a[0].files)).toBe(1);
    const b = await as(db, B, (tx) => rows(tx, 'select * from public.my_storage()'));
    expect(Number(b[0].files)).toBe(0);
  });
});

describe('media cleanup list', () => {
  it('each user sees and clears only their own entries', async () => {
    await seedA();
    const ts = new Date().toISOString();
    await as(db, A, (tx) => applyBatch(tx, [{ t: 'media', op: 'insert', row: { id: id(200), entry_id: id(6), uploader_id: A, type: 'image', original_name: 'original.png', created_at: ts } }]));
    await as(db, A, (tx) => applyBatch(tx, [{ t: 'media', op: 'delete', id: id(200) }]));
    const mine = await as(db, A, (tx) => rows(tx, 'select * from public.my_media_garbage(10)'));
    expect(mine).toHaveLength(1);
    expect(await as(db, B, (tx) => rows(tx, 'select * from public.my_media_garbage(10)'))).toHaveLength(0);
    await as(db, B, (tx) => tx.query('select public.clear_media_garbage($1)', [[mine[0].id]]));
    expect(await as(db, A, (tx) => rows(tx, 'select * from public.my_media_garbage(10)'))).toHaveLength(1);
    await as(db, A, (tx) => tx.query('select public.clear_media_garbage($1)', [[mine[0].id]]));
    expect(await as(db, A, (tx) => rows(tx, 'select * from public.my_media_garbage(10)'))).toHaveLength(0);
  });
});

describe('backups and keep-alive', () => {
  it('anyone can bump the keep-alive; nobody but the owner can write app_status', async () => {
    await as(db, null, (tx) => tx.query('select public.keep_alive()'));
    expect(await rows(db, `select key from public.app_status where key = 'keep_alive'`)).toEqual([{ key: 'keep_alive' }]);
    await expect(as(db, null, (tx) => tx.query(`select * from public.app_status`))).rejects.toThrow();
    await expect(as(db, A, (tx) => tx.query(`insert into public.app_status (key) values ('last_backup')`))).rejects.toThrow();
    await expect(as(db, A, (tx) => tx.query(`update public.app_status set value = '{"x":1}'`))).rejects.toThrow();
    expect((await as(db, A, (tx) => rows(tx, `select key from public.app_status order by key`))).map((r) => r.key)).toEqual(['keep_alive', 'max_members']);
  });

  it('signed-in users can see the database size; signed-out cannot', async () => {
    const [r] = await as(db, A, (tx) => rows<{ db_size: string }>(tx, 'select public.db_size()'));
    expect(Number(r.db_size)).toBeGreaterThan(0);
    await expect(as(db, null, (tx) => tx.query('select public.db_size()'))).rejects.toThrow();
  });
});

describe('versions (stage 4)', () => {
  it('a new version replaces the current flag in one batch; deleting it brings the old one back', async () => {
    await seedA();
    const ts = new Date().toISOString();
    await as(db, A, (tx) =>
      applyBatch(tx, [
        { t: 'note_versions', op: 'update', row: { id: id(5), is_current: false } },
        { t: 'note_versions', op: 'insert', row: { id: id(30), note_id: id(4), version_number: 2, is_current: true, created_at: ts } },
        { t: 'entries', op: 'insert', row: { id: id(31), version_id: id(30), author_id: A, side: 'right', type: 'text', body: 'v2', created_at: ts } },
      ]),
    );
    const cur = () => rows(db, `select id from public.note_versions where note_id = $1 and is_current`, [id(4)]);
    expect(await cur()).toEqual([{ id: id(30) }]);
    // two current versions are refused
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'note_versions', op: 'update', row: { id: id(5), is_current: true } }]))).rejects.toThrow();
    // B can't see or add versions to A's note
    expect(await as(db, B, (tx) => rows(tx, `select id from public.note_versions where note_id = $1`, [id(4)]))).toEqual([]);
    await as(db, A, (tx) =>
      applyBatch(tx, [
        { t: 'note_versions', op: 'delete', id: id(30) },
        { t: 'note_versions', op: 'update', row: { id: id(5), is_current: true } },
      ]),
    );
    expect(await cur()).toEqual([{ id: id(5) }]);
    expect(await rows(db, `select count(*)::int as n from public.entries where id = $1`, [id(31)])).toEqual([{ n: 0 }]);
  });
});

describe('dates (stage 5)', () => {
  it('only people who can see the note can see or add its dates; a date must sit on a bubble of the same version', async () => {
    await seedA();
    const ts = new Date().toISOString();
    await as(db, A, (tx) =>
      applyBatch(tx, [
        { t: 'entries', op: 'insert', row: { id: id(40), version_id: id(5), author_id: A, side: 'right', type: 'text', body: '', created_at: ts } },
        { t: 'note_dates', op: 'insert', row: { id: id(41), version_id: id(5), entry_id: id(40), start_date: '2026-12-25', start_time: '15:00', reminder: true } },
      ]),
    );
    expect(await as(db, A, (tx) => rows(tx, `select start_date::text, start_time::text from public.note_dates`))).toEqual([{ start_date: '2026-12-25', start_time: '15:00:00' }]);
    expect(await as(db, B, (tx) => rows(tx, `select id from public.note_dates`))).toEqual([]);
    await expect(
      as(db, B, (tx) => applyBatch(tx, [{ t: 'note_dates', op: 'insert', row: { id: id(42), version_id: id(5), start_date: '2026-12-25' } }])),
    ).rejects.toThrow();
    await expect(as(db, B, (tx) => applyBatch(tx, [{ t: 'note_dates', op: 'delete', id: id(41) }]))).resolves.not.toThrow();
    expect(await rows(db, `select count(*)::int as n from public.note_dates`)).toEqual([{ n: 1 }]);
    // ranges must end after they start
    await expect(
      as(db, A, (tx) => applyBatch(tx, [{ t: 'note_dates', op: 'insert', row: { id: id(43), version_id: id(5), start_date: '2026-12-25', end_date: '2026-12-20' } }])),
    ).rejects.toThrow();
    // deleting the bubble deletes its date
    await as(db, A, (tx) => applyBatch(tx, [{ t: 'entries', op: 'delete', id: id(40) }]));
    expect(await rows(db, `select count(*)::int as n from public.note_dates`)).toEqual([{ n: 0 }]);
  });
});

describe('notifications (stage 5)', () => {
  it('people see and mark only their own notifications and devices; nobody signed in can add notifications', async () => {
    await seedA();
    await db.query(`insert into public.notifications (user_id, kind, title, ref_key) values ($1, 'reminder', 'mine', 'k1'), ($2, 'reminder', 'theirs', 'k2')`, [A, B]);
    expect(await as(db, A, (tx) => rows(tx, `select title from public.notifications`))).toEqual([{ title: 'mine' }]);
    await as(db, A, (tx) => tx.query(`update public.notifications set read_at = now()`));
    expect(await rows(db, `select title from public.notifications where read_at is not null`)).toEqual([{ title: 'mine' }]);
    await expect(as(db, A, (tx) => tx.query(`update public.notifications set title = 'x'`))).rejects.toThrow();
    await expect(as(db, A, (tx) => tx.query(`insert into public.notifications (user_id, kind, title, ref_key) values ($1, 'system', 'fake', 'k3')`, [A]))).rejects.toThrow();
    await as(db, A, (tx) => tx.query(`select public.save_push_subscription('https://push.example/1', 'p', 'a', 'ua')`));
    expect(await as(db, B, (tx) => rows(tx, `select endpoint from public.push_subscriptions`))).toEqual([]);
    // the same device signing in as B moves to B
    await as(db, B, (tx) => tx.query(`select public.save_push_subscription('https://push.example/1', 'p2', 'a2', 'ua')`));
    expect(await rows(db, `select user_id from public.push_subscriptions`)).toEqual([{ user_id: B }]);
    await expect(as(db, A, (tx) => tx.query(`select * from public.reminder_candidates()`))).rejects.toThrow();
  });
});

describe('whiteboards and links (stage 6)', () => {
  it('whiteboards follow their note; a drawing needs a whiteboard note', async () => {
    await seedA();
    const ts = new Date().toISOString();
    await as(db, A, (tx) =>
      applyBatch(tx, [
        { t: 'notes', op: 'insert', row: { id: id(50), folder_id: id(1), author_id: A, type: 'whiteboard', title: 'sketch', is_central: false, created_at: ts } },
        { t: 'whiteboards', op: 'insert', row: { note_id: id(50), scene_json: { elements: [{ type: 'text', text: 'hi' }] }, search_text: 'hi' } },
      ]),
    );
    // no version for a whiteboard
    expect(await rows(db, `select count(*)::int as n from public.note_versions where note_id = $1`, [id(50)])).toEqual([{ n: 0 }]);
    await as(db, A, (tx) => applyBatch(tx, [{ t: 'whiteboards', op: 'update', row: { note_id: id(50), search_text: 'hello' } }]));
    expect(await rows(db, `select search_text from public.whiteboards`)).toEqual([{ search_text: 'hello' }]);
    expect(await as(db, B, (tx) => rows(tx, `select note_id from public.whiteboards`))).toEqual([]);
    await expect(as(db, B, (tx) => applyBatch(tx, [{ t: 'whiteboards', op: 'update', row: { note_id: id(50), search_text: 'x' } }]))).resolves.not.toThrow();
    expect(await rows(db, `select search_text from public.whiteboards`)).toEqual([{ search_text: 'hello' }]);
    // a chat note can't get a drawing
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'whiteboards', op: 'insert', row: { note_id: id(4) } }]))).rejects.toThrow();
    // deleting the note deletes the drawing
    await as(db, A, (tx) => applyBatch(tx, [{ t: 'notes', op: 'delete', id: id(50) }]));
    expect(await rows(db, `select count(*)::int as n from public.whiteboards`)).toEqual([{ n: 0 }]);
  });

  it('links and link folders are private; names are unique per person; no folder inside itself', async () => {
    await seedA();
    await as(db, A, (tx) =>
      applyBatch(tx, [
        { t: 'link_folders', op: 'insert', row: { id: id(60), user_id: A, name: 'Docs' } },
        { t: 'link_folders', op: 'insert', row: { id: id(61), user_id: A, name: 'Work', parent_id: id(60) } },
        { t: 'saved_links', op: 'insert', row: { id: id(62), user_id: A, link_folder_id: id(61), title: 'Plan', url: 'https://example.com' } },
      ]),
    );
    expect(await as(db, B, (tx) => rows(tx, `select id from public.saved_links union all select id from public.link_folders`))).toEqual([]);
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'link_folders', op: 'insert', row: { id: id(63), user_id: A, name: 'docs' } }]))).rejects.toThrow();
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'link_folders', op: 'update', row: { id: id(60), parent_id: id(61) } }]))).rejects.toThrow();
    // B can use the same name, can't put links in A's folder or pretend to be A
    await as(db, B, (tx) => applyBatch(tx, [{ t: 'link_folders', op: 'insert', row: { id: id(64), user_id: B, name: 'Docs' } }]));
    await expect(as(db, B, (tx) => applyBatch(tx, [{ t: 'saved_links', op: 'insert', row: { id: id(65), user_id: B, link_folder_id: id(60), title: 'x', url: 'https://x.y' } }]))).rejects.toThrow();
    await expect(as(db, B, (tx) => applyBatch(tx, [{ t: 'saved_links', op: 'insert', row: { id: id(66), user_id: A, title: 'x', url: 'https://x.y' } }]))).rejects.toThrow();
    await expect(as(db, A, (tx) => applyBatch(tx, [{ t: 'saved_links', op: 'insert', row: { id: id(67), user_id: A, title: 'x', url: 'javascript:alert(1)' } }]))).rejects.toThrow();
    // deleting a folder deletes what's inside
    await as(db, A, (tx) => applyBatch(tx, [{ t: 'link_folders', op: 'delete', id: id(60) }]));
    expect(await rows(db, `select count(*)::int as n from public.saved_links`)).toEqual([{ n: 0 }]);
  });
});
