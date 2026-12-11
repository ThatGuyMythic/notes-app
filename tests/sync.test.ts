import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { LocalDb } from '../src/lib/db';
import { localLookup } from '../src/lib/lookup';
import { commit, SyncEngine } from '../src/lib/sync';
import { BackendError, type Backend, type Deletion } from '../src/services/backend';
import { planMessage, type Ctx } from '../src/shared/resolver';
import type { Op } from '../src/shared/types';

const U = 'user';
let n = 0;
const env = { userId: U, now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, ++n)).toISOString(), newId: () => `id${++n}` };

class FakeBackend implements Backend {
  configured = true;
  sent: Op[][] = [];
  mode: 'ok' | 'offline' | 'reject' = 'ok';
  serverRows: Record<string, Record<string, unknown>[]> = {};
  deletions: Deletion[] = [];
  async currentUserId() { return U; }
  onAuthChange() { return () => {}; }
  async signIn() {}
  async signUp() { return { needsConfirmation: false }; }
  async signOut() {}
  async usernameProblem() { return null; }
  async setDisplayName() {}
  async accessToken() { return 'tok'; }
  functionsUrl = '';
  publicKey = '';
  async myStorage() { return { originals: 0, display: 0, files: 0 }; }
  async serverStatus() { return { dbBytes: 0 }; }
  async savePushSubscription() {}
  async removePushSubscription() {}
  async notifications() { return []; }
  async unreadCount() { return 0; }
  async markRead() {}
  async resetPassword() {}
  async setPassword() {}
  onPasswordRecovery() { return () => {}; }
  folderIds: string[] | null = null;
  async rpc(fn: string) { return (fn === 'my_folder_ids' ? this.folderIds : null) as any; }
  async applyBatch(ops: Op[]) {
    if (this.mode === 'offline') throw new BackendError('Failed to fetch', 'network');
    if (this.mode === 'reject') throw new BackendError('A folder named "ideas" already exists', 'rejected');
    this.sent.push(ops);
  }
  async pull(table: string, _since: string | null, offset: number, limit: number) {
    return (this.serverRows[table] ?? []).slice(offset, offset + limit);
  }
  async pullDeletions(after: number) { return this.deletions.filter((d) => d.id > after); }
}

let d: LocalDb;
let be: FakeBackend;
let engine: SyncEngine;
const home: Ctx = { mode: 'home', folderId: 'main', side: 'right' };
const now = '2026-01-01T00:00:00.000Z';

async function seedMain() {
  await d.folders.put({ id: 'main', owner_id: U, parent_folder_id: null, name: 'main', color: '#7aa7d9', avatar: null, pinned: false, is_shared: false, is_main: true, created_at: now, updated_at: now });
  await d.notes.put({ id: 'mc', folder_id: 'main', author_id: U, type: 'chat', title: null, is_central: true, pinned: false, created_at: now, updated_at: now });
  await d.note_versions.put({ id: 'mv', note_id: 'mc', version_number: 1, label: null, is_current: true, created_at: now, updated_at: now });
}

async function send(text: string, ctx = home) {
  const plan = await planMessage(text, ctx, localLookup(d, U), env);
  const replyId = await d.replies.add({ thread: 'home', msgId: 'm', text: plan.reply, status: 'ok', created_at: now });
  if (plan.ops.length) await commit(d, plan.ops, `msg${++n}`, replyId);
  return { plan, replyId };
}

beforeEach(async () => {
  d = new LocalDb(`test-${Math.random()}`);
  be = new FakeBackend();
  engine = new SyncEngine(d, be);
  await seedMain();
});

describe('offline queue', () => {
  it('works fully offline and keeps messages in order', async () => {
    be.mode = 'offline';
    await send('#ideas');
    await send('ideas *plan\nfirst');
    expect(await d.folders.count()).toBe(2);
    await engine.run();
    expect(await d.outbox.count()).toBe(2);
    expect(engine.status.online).toBe(false);

    be.mode = 'ok';
    await engine.run();
    expect(await d.outbox.count()).toBe(0);
    // folder batch first, then the note that lives in it
    expect(be.sent[0][0]).toMatchObject({ t: 'folders', op: 'insert', row: { name: 'ideas' } });
    expect(be.sent[1][0]).toMatchObject({ t: 'notes', op: 'insert', row: { title: 'plan' } });
  });

  it('a message the server rejects is undone locally and its reply says so', async () => {
    be.mode = 'reject';
    const { replyId } = await send('#ideas\nhello');
    expect(await d.folders.count()).toBe(2);
    await engine.run();
    expect(await d.folders.count()).toBe(1);
    expect(await d.notes.count()).toBe(1);
    expect(await d.entries.count()).toBe(0);
    expect(await d.outbox.count()).toBe(0);
    const reply = await d.replies.get(replyId);
    expect(reply).toMatchObject({ status: 'rejected' });
    expect(reply!.text).toMatch(/^Not saved: A folder named "ideas"/);
  });

  it('a rejected delete puts the rows back', async () => {
    await send('#ideas\nhello');
    await engine.run();
    const folder = (await d.folders.toArray()).find((f) => f.name === 'ideas')!;
    be.mode = 'reject';
    await commit(d, [{ t: 'folders', op: 'delete', id: folder.id }], 'del');
    expect(await d.entries.count()).toBe(0);
    await engine.run();
    expect(await d.folders.get(folder.id)).toBeTruthy();
    expect(await d.entries.count()).toBe(1);
  });
});

describe('pulling server changes', () => {
  it('copies rows in and applies deletions with their children', async () => {
    be.serverRows.folders = [{ id: 'f2', owner_id: U, parent_folder_id: null, name: 'from phone', color: '#000', avatar: null, pinned: false, is_shared: false, is_main: false, created_at: now, updated_at: '2026-01-02T00:00:00Z' }];
    be.serverRows.notes = [{ id: 'n2', folder_id: 'f2', author_id: U, type: 'chat', title: null, is_central: true, pinned: false, created_at: now, updated_at: '2026-01-02T00:00:00Z' }];
    await engine.run();
    expect(await d.folders.get('f2')).toBeTruthy();
    expect(await d.notes.get('n2')).toBeTruthy();

    be.serverRows = {};
    be.deletions = [{ id: 1, table_name: 'folders', row_id: 'f2' }];
    await engine.run();
    expect(await d.folders.get('f2')).toBeUndefined();
    expect(await d.notes.get('n2')).toBeUndefined();
  });

  it('does not overwrite local changes that are still waiting to be sent', async () => {
    be.mode = 'offline';
    await send('main\nlocal only');
    be.serverRows.folders = [{ id: 'main', owner_id: U, parent_folder_id: null, name: 'main', color: '#123456', avatar: null, pinned: false, is_shared: false, is_main: true, created_at: now, updated_at: '2026-01-03T00:00:00Z' }];
    await engine.run();
    expect((await d.folders.get('main'))!.color).toBe('#7aa7d9');
  });
});
