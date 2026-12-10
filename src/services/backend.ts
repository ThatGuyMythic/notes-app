// The only place the app talks to its server. Swap this file's implementation
// to change providers; nothing else imports Supabase directly.
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { Op, SyncedTable } from '../shared/types';

export class BackendError extends Error {
  constructor(
    message: string,
    /** network: try again later. rejected: the server refused this change for good. */
    readonly kind: 'network' | 'rejected' | 'auth',
  ) {
    super(message);
  }
}

export interface Deletion {
  id: number;
  table_name: string;
  row_id: string;
}

export interface Backend {
  readonly configured: boolean;
  currentUserId(): Promise<string | null>;
  onAuthChange(cb: (userId: string | null) => void): () => void;
  signIn(email: string, password: string): Promise<void>;
  signUp(email: string, password: string, username: string, displayName: string): Promise<{ needsConfirmation: boolean }>;
  signOut(): Promise<void>;
  usernameAvailable(username: string): Promise<boolean>;
  /** Applies one message's ops atomically. */
  applyBatch(ops: Op[]): Promise<void>;
  /** Rows changed after `since`, oldest first. */
  pull(table: SyncedTable, since: string | null, offset: number, limit: number): Promise<Record<string, unknown>[]>;
  pullDeletions(afterId: number, limit: number): Promise<Deletion[]>;
  /** The signed-in user's token, for calling server functions. */
  accessToken(): Promise<string | null>;
  /** Base URL of server functions. */
  readonly functionsUrl: string;
  readonly publicKey: string;
  myStorage(): Promise<{ originals: number; display: number; files: number }>;
  /** Database size in bytes and when the weekly server backup last ran. */
  serverStatus(): Promise<{ dbBytes: number; lastBackup: string | null; backupError: string | null }>;
}

// Trim: a value pasted into a hosting dashboard can carry a stray line break or
// spaces, which the Supabase client ignores but a hand-built URL does not.
const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.trim().replace(/\/+$/, '') || undefined;
const key = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() || undefined;

function classify(error: { message?: string; code?: string } | null): BackendError {
  const code = error?.code ?? '';
  const raw = error?.message ?? 'Unknown error';
  const message = raw.replace(/^NAMING:\s*/, '');
  if (!code || code.startsWith('PGRST0') || code.startsWith('5') || /fetch|network|timeout/i.test(raw)) {
    return new BackendError(message, 'network');
  }
  if (code === 'PGRST301' || code === 'PGRST302' || /JWT/i.test(raw)) return new BackendError(message, 'auth');
  if (code === '42501') return new BackendError("You don't have access to that.", 'rejected');
  if (code === '23505') return new BackendError('That name was just taken on another device.', 'rejected');
  return new BackendError(message, 'rejected');
}

class SupabaseBackend implements Backend {
  readonly configured = Boolean(url && key);
  readonly functionsUrl = `${url ?? ''}/functions/v1`;
  readonly publicKey = key ?? '';
  private sb: SupabaseClient | null = this.configured
    ? createClient(url!, key!, { auth: { persistSession: true, autoRefreshToken: true } })
    : null;

  private get client() {
    if (!this.sb) throw new BackendError('Supabase is not configured (see README).', 'network');
    return this.sb;
  }

  async currentUserId() {
    if (!this.sb) return null;
    // getSession reads the stored session, so it also works offline
    const { data } = await this.sb.auth.getSession();
    return data.session?.user.id ?? null;
  }

  onAuthChange(cb: (userId: string | null) => void) {
    if (!this.sb) return () => {};
    const { data } = this.sb.auth.onAuthStateChange((_e, session) => cb(session?.user.id ?? null));
    return () => data.subscription.unsubscribe();
  }

  async signIn(email: string, password: string) {
    const { error } = await this.client.auth.signInWithPassword({ email, password });
    if (error) throw new BackendError(error.message, 'rejected');
  }

  async signUp(email: string, password: string, username: string, displayName: string) {
    const { data, error } = await this.client.auth.signUp({
      email,
      password,
      options: { data: { username: username.toLowerCase(), display_name: displayName } },
    });
    if (error) throw new BackendError(error.message, 'rejected');
    return { needsConfirmation: !data.session };
  }

  async signOut() {
    await this.client.auth.signOut();
  }

  async usernameAvailable(username: string) {
    const { data, error } = await this.client.rpc('username_available', { u: username });
    if (error) throw classify(error);
    return Boolean(data);
  }

  async applyBatch(ops: Op[]) {
    let res;
    try {
      res = await this.client.rpc('apply_batch', { ops });
    } catch (e) {
      throw new BackendError(String(e), 'network');
    }
    if (res.error) throw classify(res.error);
  }

  async pull(table: SyncedTable, since: string | null, offset: number, limit: number) {
    let q = this.client.from(table).select('*');
    if (since) q = q.gt('updated_at', since);
    const { data, error } = await q.order('updated_at', { ascending: true }).range(offset, offset + limit - 1);
    if (error) throw classify(error);
    return data ?? [];
  }

  async accessToken() {
    if (!this.sb) return null;
    const { data } = await this.sb.auth.getSession();
    return data.session?.access_token ?? null;
  }

  async myStorage() {
    const { data, error } = await this.client.rpc('my_storage');
    if (error) throw classify(error);
    const r = (Array.isArray(data) ? data[0] : data) ?? {};
    return { originals: Number(r.originals ?? 0), display: Number(r.display ?? 0), files: Number(r.files ?? 0) };
  }

  async serverStatus() {
    const [size, status] = await Promise.all([
      this.client.rpc('db_size'),
      this.client.from('app_status').select('key, value, updated_at').eq('key', 'last_backup').maybeSingle(),
    ]);
    if (size.error) throw classify(size.error);
    const v = (status.data?.value ?? {}) as { ok?: boolean; error?: string };
    return {
      dbBytes: Number(size.data ?? 0),
      lastBackup: status.data && v.ok !== false ? (status.data.updated_at as string) : null,
      backupError: v.ok === false ? v.error ?? 'failed' : null,
    };
  }

  async pullDeletions(afterId: number, limit: number) {
    const { data, error } = await this.client
      .from('sync_deletions')
      .select('id, table_name, row_id')
      .gt('id', afterId)
      .order('id', { ascending: true })
      .limit(limit);
    if (error) throw classify(error);
    return (data ?? []) as Deletion[];
  }
}

export const backend: Backend = new SupabaseBackend();
