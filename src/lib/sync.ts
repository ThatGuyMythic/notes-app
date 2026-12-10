// Offline-first sync: local changes go into an ordered outbox and are sent one
// message at a time; server changes are pulled only when the outbox is empty.
import type { Backend } from '../services/backend';
import { BackendError } from '../services/backend';
import type { Op, SyncedTable } from '../shared/types';
import { DATA_TABLES, getMeta, setMeta, type LocalDb } from './db';
import { applyInverse, applyOps, deleteCascade } from './localOps';

export interface SyncStatus {
  online: boolean;
  pending: number;
  syncing: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
}

type Listener = () => void;

const PAGE = 1000;
const OVERLAP_MS = 2 * 60 * 1000;
const PULL_TABLES: SyncedTable[] = ['profiles', 'settings', 'folders', 'notes', 'note_versions', 'entries', 'entry_items', 'media', 'note_dates', 'whiteboards', 'link_folders', 'saved_links', 'entry_edits'];

/** Writes ops locally and queues them for the server, in one local transaction. */
/** Writes ops locally and queues them for the server. Returns the ops that would reverse them. */
export async function commit(d: LocalDb, ops: Op[], msgId: string, replyId?: number): Promise<Op[]> {
  const tables = [...DATA_TABLES.map((t) => (d as any)[t]), d.outbox];
  return d.transaction('rw', tables, async () => {
    const inverse = await applyOps(d, ops);
    await d.outbox.add({ msgId, ops, inverse, replyId, createdAt: new Date().toISOString(), attempts: 0 });
    return inverse;
  });
}

/** Server timestamps come back in the database's time zone; store them all as UTC ISO strings. */
function normalizeTimes(row: Record<string, unknown>) {
  const out: Record<string, unknown> = { ...row };
  for (const k of Object.keys(out)) {
    const v = out[k];
    if ((k.endsWith('_at') || k === 'joined_at') && typeof v === 'string') {
      const ms = Date.parse(v);
      if (!Number.isNaN(ms)) out[k] = new Date(ms).toISOString();
    }
  }
  return out;
}

export class SyncEngine {
  status: SyncStatus = { online: true, pending: 0, syncing: false, lastSyncAt: null, lastError: null };
  private listeners = new Set<Listener>();
  private running: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  onRejected: (message: string) => void = () => {};

  constructor(
    private d: LocalDb,
    private backend: Backend,
  ) {}

  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };
  getStatus = () => this.status;
  private set(patch: Partial<SyncStatus>) {
    this.status = { ...this.status, ...patch };
    this.listeners.forEach((l) => l());
  }

  /** Run a sync soon (coalesces bursts of calls). */
  kick(delay = 50) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.run();
    }, delay);
  }

  async run(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      do {
        this.again = false;
        await this.once();
      } while (this.again);
    })().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async once() {
    if (!this.backend.configured) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.set({ online: false, pending: await this.d.outbox.count() });
      return;
    }
    // Only one window syncs at a time (the installed app and a browser tab
    // share one local database); the other just sees the results.
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (locks?.request) {
      await locks.request('notes-sync', { ifAvailable: true }, async (lock) => {
        if (lock) await this.syncNow();
        else this.set({ pending: await this.d.outbox.count() });
      });
    } else {
      await this.syncNow();
    }
  }

  private async syncNow() {
    this.set({ syncing: true });
    try {
      const drained = await this.push();
      if (drained) await this.pull();
      this.set({ online: true, lastSyncAt: new Date().toISOString(), lastError: null });
    } catch (e) {
      const err = e as BackendError;
      this.set({ online: err.kind !== 'network', lastError: err.message });
    } finally {
      this.set({ syncing: false, pending: await this.d.outbox.count() });
    }
  }

  /** Sends queued messages in order. Returns true when the queue is empty. */
  async push(): Promise<boolean> {
    for (;;) {
      const item = await this.d.outbox.orderBy('seq').first();
      if (!item) return true;
      this.set({ pending: await this.d.outbox.count() });
      try {
        await this.backend.applyBatch(item.ops);
        await this.d.outbox.delete(item.seq!);
      } catch (e) {
        const err = e instanceof BackendError ? e : new BackendError(String(e), 'network');
        if (err.kind !== 'rejected') {
          await this.d.outbox.update(item.seq!, { attempts: item.attempts + 1 });
          throw err;
        }
        await this.reject(item.seq!, err.message);
      }
    }
  }

  /** The server refused a message: undo it on this device and say so. */
  private async reject(seq: number, message: string) {
    const d = this.d;
    const tables = [...DATA_TABLES.map((t) => (d as any)[t]), d.outbox, d.replies];
    let replied = false;
    await d.transaction('rw', tables, async () => {
      const item = await d.outbox.get(seq);
      if (!item) return;
      await applyInverse(d, item.inverse);
      await d.outbox.delete(seq);
      if (item.replyId) {
        replied = (await d.replies.update(item.replyId, { status: 'rejected', text: `Not saved: ${message}`, open: undefined })) > 0;
      }
    });
    if (!replied) this.onRejected(`Change undone: ${message}`);
  }

  /** Copies server changes into the local database. */
  async pull() {
    const d = this.d;
    // all tables at once: one round trip instead of eight in a row
    const results = await Promise.all(PULL_TABLES.map((t) => this.pullTable(t)));
    if (results.includes(false)) return; // local changes appeared mid-pull; next run retries
    let after = (await getMeta<number>('cursor:deletions')) ?? 0;
    for (;;) {
      const dels = await this.backend.pullDeletions(Math.max(0, after - 200), PAGE);
      const fresh = dels.filter((x) => x.id > after);
      if (fresh.length === 0) break;
      const tables = [...DATA_TABLES.map((t) => (d as any)[t]), d.outbox];
      const ok = await d.transaction('rw', tables, async () => {
        if ((await d.outbox.count()) > 0) return false;
        for (const x of fresh) await deleteCascade(d, x.table_name, x.row_id);
        return true;
      });
      if (!ok) return;
      after = fresh[fresh.length - 1].id;
      await setMeta('cursor:deletions', after);
      if (dels.length < PAGE) break;
    }
    await this.checkAccess();
  }

  /**
   * Shared folders: memberships are re-read whole (they're few), folders this
   * person can no longer reach are removed here, and when a folder was newly
   * shared with them everything is pulled again from the start (its rows are
   * older than the last pull, so the normal "changed since" pull misses them).
   */
  private async checkAccess() {
    const d = this.d;
    const ids = await this.backend.rpc<string[] | null>('my_folder_ids');
    if (!Array.isArray(ids)) return;
    const members: Record<string, unknown>[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const rows = await this.backend.pull('folder_members', null, offset, PAGE);
      members.push(...rows.map(normalizeTimes));
      if (rows.length < PAGE) break;
    }
    const reach = new Set(ids);
    const known = await getMeta<string[]>('access:folders');
    const ok = await d.transaction('rw', [...DATA_TABLES.map((t) => (d as any)[t]), d.outbox], async () => {
      if ((await d.outbox.count()) > 0) return false;
      await d.folder_members.clear();
      await d.folder_members.bulkPut(members as any);
      const lost = (await d.folders.toArray()).filter((f) => !reach.has(f.id));
      for (const f of lost) await deleteCascade(d, 'folders', f.id);
      return true;
    });
    if (!ok) return;
    const gained = known ? ids.some((id) => !known.includes(id)) : false;
    await setMeta('access:folders', ids);
    if (gained) {
      for (const t of PULL_TABLES) await setMeta(`cursor:${t}`, null);
      await Promise.all(PULL_TABLES.map((t) => this.pullTable(t)));
    }
  }

  /** Pulls one table. Returns false if local changes appeared while pulling. */
  private async pullTable(t: SyncedTable): Promise<boolean> {
    const cursorKey = `cursor:${t}`;
    const cursor = await getMeta<string>(cursorKey);
    const since = cursor ? new Date(Date.parse(cursor) - OVERLAP_MS).toISOString() : null;
    let max = cursor ?? null;
    for (let offset = 0; ; offset += PAGE) {
      const rows = await this.backend.pull(t, since, offset, PAGE);
      if (rows.length === 0) break;
      const ok = await this.writePulled(t, rows);
      if (!ok) return false;
      for (const r of rows) {
        const at = new Date(Date.parse(String(r.updated_at))).toISOString();
        if (!max || at > max) max = at;
      }
      if (rows.length < PAGE) break;
    }
    if (max) await setMeta(cursorKey, max);
    return true;
  }

  private async writePulled(t: SyncedTable, rows: Record<string, unknown>[]) {
    const d = this.d;
    return d.transaction('rw', [(d as any)[t], d.outbox], async () => {
      if ((await d.outbox.count()) > 0) return false;
      let out = rows.map(normalizeTimes);
      // Postgres sends times as "15:00:00"; the app uses "15:00"
      if (t === 'note_dates') {
        out = out.map((r) => ({
          ...r,
          start_time: typeof r.start_time === 'string' ? r.start_time.slice(0, 5) : r.start_time,
          end_time: typeof r.end_time === 'string' ? r.end_time.slice(0, 5) : r.end_time,
        }));
      }
      await (d as any)[t].bulkPut(out);
      return true;
    });
  }
}

