import { beforeEach, describe, expect, it } from 'vitest';
import { as, freshDb, rows, signUp, type Db } from './harness';

const A = '00000000-0000-4000-8000-00000000000a';
const C = '00000000-0000-4000-8000-00000000000c';
let db: Db;

beforeEach(async () => {
  db = await freshDb();
  await signUp(db, A, 'alice');
});

const problem = async (u: string) => (await rows(db, `select public.username_problem($1) as p`, [u]))[0].p as string | null;

describe('username rules', () => {
  it('turns away curse words, slurs and bodily-function words, also spelled with numbers', async () => {
    for (const u of ['poopbutt124', 'p00pbutt', 'fuuuck_you', 'sh1thead', 'a55_man', 'b1tch99', 'peepee', 'xx_fart_xx', 'big_turd', 'n1gg3r', 'f4ggot', 'tw4t', 'ass', 'kingpoo', 'cumlord']) {
      expect(await problem(u), u).toMatch(/isn’t allowed/);
    }
  });

  it('lets everyday names through, even ones that contain a short rude word', async () => {
    for (const u of ['olives', 'thatguymythic', 'admin', 'classic_cars', 'bass_player', 'assistant', 'saturday_kid', 'peacock7', 'title_fight', 'swimming_pool', 'butterfly', 'button', 'scunthorpe', 'shampoo', 'japan_trip', 'raccoon', 'speedy', 'basement']) {
      expect(await problem(u), u).toBeNull();
    }
  });

  it('says when a name is taken or malformed', async () => {
    expect(await problem('alice')).toMatch(/taken/);
    expect(await problem('no')).toMatch(/3 to 20/);
  });

  it('blocks a rude name at sign-up and when changing a username later', async () => {
    await expect(signUp(db, C, 'shitlord')).rejects.toThrow(/isn't allowed/);
    await expect(as(db, A, (tx) => tx.query(`update public.profiles set username = 'p00per' where id = $1`, [A]))).rejects.toThrow(/isn't allowed/);
  });

  it('an existing name made before the rule keeps working (poopbutt123)', async () => {
    await rows(db, `alter table public.profiles disable trigger name_rules`);
    await rows(db, `update public.profiles set username = 'poopbutt123' where id = $1`, [A]);
    await rows(db, `alter table public.profiles enable trigger name_rules`);
    await as(db, A, (tx) => tx.query(`update public.profiles set display_name = 'Haley' where id = $1`, [A]));
    expect((await rows(db, `select username, display_name from public.profiles where id = $1`, [A]))[0]).toEqual({ username: 'poopbutt123', display_name: 'Haley' });
    // nobody else can take a name like it
    expect(await problem('poopbutt1234')).toMatch(/isn’t allowed/);
  });

  it('display names can be changed, up to 40 characters', async () => {
    await as(db, A, (tx) => tx.query(`update public.profiles set display_name = '  Al  ' where id = $1`, [A]));
    expect((await rows(db, `select display_name from public.profiles where id = $1`, [A]))[0].display_name).toBe('Al');
    await expect(as(db, A, (tx) => tx.query(`update public.profiles set display_name = $2 where id = $1`, [A, 'x'.repeat(41)]))).rejects.toThrow(/40/);
  });
});
