// Game art: everyone signed in can read it; only admins can add, change or remove it.
import { beforeEach, describe, expect, it } from 'vitest';
import { as, freshDb, signUp, type Db } from './harness';

const ADMIN = '00000000-0000-4000-8000-0000000000a1';
const PLAYER = '00000000-0000-4000-8000-0000000000b2';
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
let db: Db;
const q = (user: string, sql: string, params: unknown[] = []) => as(db, user, async (tx) => (await tx.query<any>(sql, params)).rows);
const insert = `insert into public.game_art (game, art_id, png) values ('the-last-lantern', $1, $2)`;

beforeEach(async () => {
  db = await freshDb();
  await signUp(db, ADMIN, 'boss');
  await signUp(db, PLAYER, 'pat');
  await db.query(`insert into public.app_roles (user_id, role) values ($1, 'admin')`, [ADMIN]);
});

describe('game_art', () => {
  it('an admin can save art, and everyone signed in can read it', async () => {
    await q(ADMIN, insert, ['base_enemy_slime_01', PNG]);
    const rows = await q(PLAYER, `select art_id, version from public.game_art`);
    expect(rows).toEqual([{ art_id: 'base_enemy_slime_01', version: 1 }]);
  });

  it('saving again bumps the version', async () => {
    await q(ADMIN, insert, ['base_enemy_slime_01', PNG]);
    await q(ADMIN, `update public.game_art set png = $1 where art_id = 'base_enemy_slime_01'`, [PNG + 'AA']);
    expect((await q(PLAYER, `select version from public.game_art`))[0].version).toBe(2);
  });

  it('players cannot add, change or remove art', async () => {
    await expect(q(PLAYER, insert, ['base_enemy_slime_01', PNG])).rejects.toThrow();
    await q(ADMIN, insert, ['base_enemy_slime_01', PNG]);
    await q(PLAYER, `update public.game_art set png = $1`, [PNG + 'BB']);
    await q(PLAYER, `delete from public.game_art`);
    const rows = await q(ADMIN, `select png, version from public.game_art`);
    expect(rows).toEqual([{ png: PNG, version: 1 }]);
  });

  it('rejects things that are not small PNGs or have odd names', async () => {
    await expect(q(ADMIN, insert, ['base_enemy_slime_01', 'javascript:alert(1)'])).rejects.toThrow();
    await expect(q(ADMIN, insert, ['../../etc', PNG])).rejects.toThrow();
  });
});
