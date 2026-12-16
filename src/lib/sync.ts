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
// Each pull asks again for a little before the last row it saw, in case a slow
// transaction committed a row stamped earlier. A short window on every pull (a long
// one made every sync re-download everything changed in the last two minutes), and
// a wide one now and then to catch anything slower.
const OVERLAP_MS = 15 * 1000;
const WIDE_OVERLAP_MS = 5 * 60 * 1000;
const WIDE_EVERY_MS = 10 * 60 * 1000;
let lastWide = 0;
function overlap() {
  if (Date.now() - lastWide > WIDE_EVERY_MS) {
    lastWide = Date.now();
    return WIDE_OVERLAP_MS;
  }
  return OVERLAP_MS;
}
const PULL_TABLES: SyncedTable[] = ['profiles', 'settings', 'folders', 'notes', 'note_versions', 'entries', 'entry_items', 'media', 'note_dates', 'whiteboards', 'link_folders', 'saved_links', 'entry_edits'];

/** Seals text bound for locked notes (set by the app; see src/lib/locks.ts). */
let sealer: ((ops: Op[]) => Promise<Op[]>) | null = null;
export function setSealer(fn: typeof sealer) {
  sealer = fn;
}

/** Writes ops locally and queues them for the server. Returns the ops that would reverse them. */
export async function commit(d: LocalDb, ops0: Op[], msgId: string, replyId?: number): Promise<Op[]> {
  // (sealing is done first: the local transaction can't wait on encryption)
  const ops = sealer ? await sealer(ops0) : ops0;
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

/** Longest a single sync may take before the next one is allowed to start. */
const SYNC_LIMIT_MS = 90_000;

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
    // The installed app and a browser tab share one local database. Only the window
    // on screen syncs: a phone pauses windows in the background, and one paused
    // mid-sync must never stop the one in use (it used to keep the turn forever,
    // so a new account never got its first sync and nothing saved).
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden' && !this.syncHidden) {
      this.set({ pending: await this.d.outbox.count() });
      return;
    }
    const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
    if (locks?.request) {
      // take the turn even from a paused window; the window in use always wins
      await locks
        .request('notes-sync', { steal: true }, () => this.syncWithLimit())
        .catch((e) => {
          // another window on screen took the turn: it syncs instead
          if (!(e instanceof DOMException && e.name === 'AbortError')) throw e;
        });
    } else {
      await this.syncWithLimit();
    }
  }

  /** Background sync (tests, or a window that must sync while hidden). */
  syncHidden = false;

  /** A sync that hangs (a request that never answers) gives up so the next one can run. */
  private async syncWithLimit() {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        this.set({ syncing: false, lastError: 'Sync took too long; trying again.' });
        resolve();
      }, SYNC_LIMIT_MS);
    });
    try {
      await Promise.race([this.syncNow(), limit]);
    } finally {
      clearTimeout(timer);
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
    if (this.backend.pullAll && (await this.pullOnce())) return;
    // table by table (older servers)
    const results = await Promise.all(PULL_TABLES.map((t) => this.pullTable(t)));
    if (results.includes(false)) return; // local changes appeared mid-pull; next run retries
    if (!(await this.pullDeletions())) return;
    const ids = await this.backend.rpc<string[] | null>('my_folder_ids');
    if (!Array.isArray(ids)) return;
    const members: Record<string, unknown>[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const rows = await this.backend.pull('folder_members', null, offset, PAGE);
      members.push(...rows);
      if (rows.length < PAGE) break;
    }
    await this.checkAccess(ids, members);
  }

  /**
   * Everything in one request. Returns false when the server can't do that
   * (the caller then pulls table by table).
   */
  private async pullOnce(): Promise<boolean> {
    const since: Record<string, string | null> = {};
    const back = overlap();
    for (const t of PULL_TABLES) {
      const cursor = await getMeta<string>(`cursor:${t}`);
      since[t] = cursor ? new Date(Date.parse(cursor) - back).toISOString() : null;
    }
    const after = (await getMeta<number>('cursor:deletions')) ?? 0;
    const res = await this.backend.pullAll!(since, Math.max(0, after - 200), 500);
    if (!res) return false;
    // everything that fits goes in one local transaction
    const small = PULL_TABLES.filter((t) => (res.tables[t]?.length ?? 0) > 0 && res.tables[t].length < res.limit);
    if (small.length) {
      const d = this.d;
      const ok = await d.transaction('rw', [...small.map((t) => (d as any)[t]), d.outbox], async () => {
        if ((await d.outbox.count()) > 0) return false;
        for (const t of small) await this.putChanged(t, res.tables[t]);
        return true;
      });
      if (!ok) return true; // local changes appeared; next run retries
      for (const t of small) await this.advanceCursor(t, res.tables[t]);
    }
    // a big catch-up: page through those tables the usual way
    for (const t of PULL_TABLES) {
      if ((res.tables[t]?.length ?? 0) >= res.limit && !(await this.pullTable(t))) return true;
    }
    if (!(await this.applyDeletions(res.deletions, after))) return true;
    if (res.deletions.length >= 1000 && !(await this.pullDeletions())) return true;
    await this.checkAccess(res.folder_ids, res.members);
    return true;
  }

  private async advanceCursor(t: SyncedTable, rows: Record<string, unknown>[]) {
    const key = `cursor:${t}`;
    let max = (await getMeta<string>(key)) ?? null;
    for (const r of rows) {
      const at = new Date(Date.parse(String(r.updated_at))).toISOString();
      if (!max || at > max) max = at;
    }
    if (max) await setMeta(key, max);
  }

  /** Applies logged deletions newer than `after`; false if local changes appeared meanwhile. */
  private async applyDeletions(dels: { id: number; table_name: string; row_id: string }[], after: number) {
    const d = this.d;
    const fresh = dels.filter((x) => x.id > after);
    if (fresh.length === 0) return true;
    const tables = [...DATA_TABLES.map((t) => (d as any)[t]), d.outbox];
    const ok = await d.transaction('rw', tables, async () => {
      if ((await d.outbox.count()) > 0) return false;
      for (const x of fresh) await deleteCascade(d, x.table_name, x.row_id);
      return true;
    });
    if (ok) await setMeta('cursor:deletions', fresh[fresh.length - 1].id);
    return ok;
  }

  private async pullDeletions() {
    for (;;) {
      const after = (await getMeta<number>('cursor:deletions')) ?? 0;
      const dels = await this.backend.pullDeletions(Math.max(0, after - 200), PAGE);
      if (!(await this.applyDeletions(dels, after))) return false;
      if (dels.length < PAGE || dels.filter((x) => x.id > after).length === 0) return true;
    }
  }

  /**
   * Shared folders: memberships are refreshed (only rewritten when they changed),
   * folders this person can no longer reach are removed, and when a folder was newly
   * shared with them everything is pulled again from the start (its rows are older
   * than the last pull, so the normal "changed since" pull misses them).
   */
  private async checkAccess(ids: string[], rawMembers: Record<string, unknown>[]) {
    const d = this.d;
    const members = rawMembers.map(normalizeTimes);
    const reach = new Set(ids);
    const known = await getMeta<string[]>('access:folders');
    const key = (m: Record<string, unknown>) => `${m.folder_id}|${m.user_id}`;
    const sig = (list: Record<string, unknown>[]) =>
      JSON.stringify([...list].sort((a, b) => key(a).localeCompare(key(b))).map((m) => [key(m), m.updated_at, m.display_name, m.can_add, m.can_edit, m.can_delete, m.can_invite, m.reminders_opt_out, m.role]));
    const result = await d.transaction('rw', [...DATA_TABLES.map((t) => (d as any)[t]), d.outbox], async () => {
      if ((await d.outbox.count()) > 0) return null;
      if (sig((await d.folder_members.toArray()) as unknown as Record<string, unknown>[]) !== sig(members)) {
        await d.folder_members.clear();
        await d.folder_members.bulkPut(members as any);
      }
      const local = await d.folders.toArray();
      for (const f of local) if (!reach.has(f.id)) await deleteCascade(d, 'folders', f.id);
      // newly reachable folders that aren't here yet (shared with me); my own new folders are already here
      const here = new Set(local.map((f) => f.id));
      return ids.some((id) => !here.has(id));
    });
    if (result === null) return;
    if (!known || ids.length !== known.length || ids.some((id) => !known.includes(id))) await setMeta('access:folders', ids);
    if (result && known) {
      for (const t of PULL_TABLES) await setMeta(`cursor:${t}`, null);
      await Promise.all(PULL_TABLES.map((t) => this.pullTable(t)));
    }
  }

  private async pullTable(t: SyncedTable): Promise<boolean> {
    const cursorKey = `cursor:${t}`;
    const cursor = await getMeta<string>(cursorKey);
    const since = cursor ? new Date(Date.parse(cursor) - OVERLAP_MS).toISOString() : null; // table-by-table path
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
      await this.putChanged(t, rows);
      return true;
    });
  }

  /** Writes pulled rows, skipping ones we already have (so screens don't redraw on every sync). */
  private async putChanged(t: SyncedTable, rows: Record<string, unknown>[]) {
    const d = this.d;
    let out = rows.map(normalizeTimes);
    // Postgres sends times as "15:00:00"; the app uses "15:00"
    if (t === 'note_dates') {
      out = out.map((r) => ({
        ...r,
        start_time: typeof r.start_time === 'string' ? r.start_time.slice(0, 5) : r.start_time,
        end_time: typeof r.end_time === 'string' ? r.end_time.slice(0, 5) : r.end_time,
      }));
    }
    const keyOf = t === 'whiteboards' ? 'note_id' : t === 'settings' ? 'user_id' : 'id';
    const have = await (d as any)[t].bulkGet(out.map((r) => r[keyOf]));
    const changed = out.filter((r, i) => {
      const h = have[i] as Record<string, unknown> | undefined;
      if (!h || h.updated_at !== r.updated_at) return true;
      for (const k of Object.keys(r)) if (JSON.stringify(h[k]) !== JSON.stringify(r[k])) return true;
      return false;
    });
    if (changed.length) await (d as any)[t].bulkPut(changed);
    // brand-new messages (not ones this device already had): someone else may have written
    if (t === 'entries' && this.onNewEntries) {
      const fresh = out.filter((r, i) => !have[i] && Date.now() - Date.parse(String(r.created_at)) < 5 * 60_000);
      if (fresh.length) setTimeout(() => this.onNewEntries?.(fresh as { author_id: string }[]), 0);
    }
  }

  /** Called with messages that just arrived from the server (for the "received" sound). */
  onNewEntries: ((rows: { author_id: string }[]) => void) | null = null;
}

