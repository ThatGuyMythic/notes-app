// Account roles: people see only their own role and can't give themselves one.
import { beforeEach, describe, expect, it } from 'vitest';
import { as, freshDb, signUp, type Db } from './harness';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
let db: Db;
const q = (user: string, sql: string) => as(db, user, async (tx) => (await tx.query<any>(sql)).rows);

beforeEach(async () => {
  db = await freshDb();
  await signUp(db, A, 'amy');
  await signUp(db, B, 'ben');
  await db.query(`insert into public.app_roles (user_id, role) values ($1, 'admin')`, [A]);
});

describe('app_roles', () => {
  it('shows people their own role only', async () => {
    expect(await q(A, `select role from public.app_roles`)).toEqual([{ role: 'admin' }]);
    expect(await q(B, `select role from public.app_roles`)).toEqual([]);
  });
  it('lets nobody give themselves a role, or change or remove one, from the app', async () => {
    await expect(q(B, `insert into public.app_roles (user_id, role) values ('${B}', 'admin')`)).rejects.toThrow();
    await expect(q(A, `update public.app_roles set role = 'admin' where user_id = '${A}'`)).rejects.toThrow();
    await expect(q(A, `delete from public.app_roles`)).rejects.toThrow();
  });
});
