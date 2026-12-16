import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const root = join(__dirname, '..', '..', 'supabase');

/** Fresh in-memory Postgres with the Supabase stand-in and every migration applied. */
export async function freshDb() {
  const db = new PGlite({ extensions: { pgcrypto } });
  await db.exec(readFileSync(join(root, 'tests', 'supabase_shim.sql'), 'utf8'));
  const dir = join(root, 'migrations');
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    await db.exec(readFileSync(join(dir, f), 'utf8'));
  }
  return db;
}

export type Db = Awaited<ReturnType<typeof freshDb>>;

/** Sign up a user the way Supabase Auth does (insert into auth.users). */
export async function signUp(db: Db, id: string, username: string) {
  await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`, [
    id,
    `${username}@example.com`,
    JSON.stringify({ username }),
  ]);
}

/** Run fn as a signed-in user (role authenticated, auth.uid() = userId), inside a transaction. */
export async function as<T>(db: Db, userId: string | null, fn: (tx: Db) => Promise<T>): Promise<T> {
  await db.exec('begin');
  try {
    if (userId) {
      await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [userId]);
      await db.exec('set local role authenticated');
    } else {
      await db.query(`select set_config('request.jwt.claim.sub', '', true)`);
      await db.exec('set local role anon');
    }
    const out = await fn(db);
    await db.exec('commit');
    return out;
  } catch (e) {
    await db.exec('rollback');
    throw e;
  }
}

export async function rows<T = any>(db: Db, sql: string, params: unknown[] = []) {
  return (await db.query<T>(sql, params)).rows;
}

export async function applyBatch(db: Db, ops: unknown[]) {
  await db.query('select public.apply_batch($1::jsonb)', [JSON.stringify(ops)]);
}
