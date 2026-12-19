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

/** Everything changed since the given cursors, in one request. */
export interface PullAll {
  tables: Record<string, Record<string, unknown>[]>;
  limit: number;
  deletions: Deletion[];
  folder_ids: string[];
  members: Record<string, unknown>[];
}

export interface Backend {
  readonly configured: boolean;
  currentUserId(): Promise<string | null>;
  onAuthChange(cb: (userId: string | null) => void): () => void;
  signIn(email: string, password: string): Promise<void>;
  signUp(email: string, password: string, username: string, displayName: string): Promise<{ needsConfirmation: boolean }>;
  signOut(): Promise<void>;
  /** Emails a link for setting a new password (it comes back to this app). */
  resetPassword(email: string): Promise<void>;
  /** Sets a new password for the signed-in person. */
  setPassword(password: string): Promise<void>;
  /** Called when this device's sign-in stopped working and couldn't be renewed. */
  onAuthLost?(cb: () => void): () => void;
  /** Called when someone arrives from a "set a new password" email link. */
  onPasswordRecovery(cb: () => void): () => void;
  /** Why a username can't be used (taken, not allowed…), or null when it's fine. */
  usernameProblem(username: string): Promise<string | null>;
  /** The name friends see. */
  setDisplayName(name: string): Promise<void>;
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
  /** Database size in bytes. */
  serverStatus(): Promise<{ dbBytes: number }>;
  /** This device's push subscription. */
  savePushSubscription(sub: { endpoint: string; p256dh: string; auth: string; userAgent: string }): Promise<void>;
  removePushSubscription(endpoint: string): Promise<void>;
  /** The in-app notification list, newest first. */
  notifications(limit: number): Promise<AppNotification[]>;
  unreadCount(): Promise<number>;
  markRead(ids: string[] | 'all'): Promise<void>;
  /** One-request pull (absent on old servers: the app then pulls table by table). */
  pullAll?(since: Record<string, string | null>, afterDeletion: number, limit: number): Promise<PullAll | null>;
  /** Calls `cb` when the server announces a change this person can see; returns a stop function. */
  onRemoteChange?(cb: () => void): () => void;
  /** Calls a server function (friends, sharing, edit locks). */
  rpc<T = unknown>(fn: string, args?: Record<string, unknown>): Promise<T>;
  /** My vault's wrapped key and salts (for locked notes), or null before a PIN is set. */
  vaultRow?(): Promise<{ salt: string; wrapped_key: string; recovery_salt: string; wrapped_key_recovery: string } | null>;
  /** My account's roles (like 'admin'), for features only some accounts get. */
  myRoles?(): Promise<string[]>;
  /** Art drawn in a game's drawing tool (everyone signed in can read it). */
  gameArt?(game: string): Promise<{ art_id: string; png: string; version: number }[]>;
  /** Saves (or replaces) a drawn picture. Only admins are allowed (the database checks). Returns its version. */
  saveGameArt?(game: string, artId: string, png: string): Promise<number>;
}

export interface AppNotification {
  id: string;
  kind: 'reminder' | 'invite' | 'friend' | 'system' | 'deleted' | 'message';
  title: string;
  body: string;
  route: Record<string, string> | null;
  created_at: string;
  read_at: string | null;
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
  if (code === '42501') return new BackendError(/row-level security|permission denied/i.test(raw) ? "You don't have access to that." : message, 'rejected');
  if (code === '23505') return new BackendError('That name was just taken on another device.', 'rejected');
  return new BackendError(message, 'rejected');
}

class SupabaseBackend implements Backend {
  readonly configured = Boolean(url && key);
  readonly functionsUrl = `${url ?? ''}/functions/v1`;
  readonly publicKey = key ?? '';
  private sb: SupabaseClient | null = this.configured
    ? createClient(url!, key!, {
        auth: { persistSession: true, autoRefreshToken: true },
        // a 401 from the data API means this device's sign-in no longer works
        // (e.g. "sign out everywhere" on another device): recover or ask to sign in again
        global: {
          fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
            const res = await fetch(input, init);
            if (res.status === 401 && /\/(rest|functions)\/v1\//.test(String(input instanceof Request ? input.url : input))) this.authTrouble();
            return res;
          },
        },
      })
    : null;

  private lostListeners = new Set<() => void>();
  private checking = false;
  /** The sign-in stopped working: try to renew it; if that fails, sign out on this device only. */
  private authTrouble() {
    if (this.checking || !this.sb) return;
    this.checking = true;
    void (async () => {
      try {
        const { error } = await this.sb!.auth.refreshSession();
        if (!error) return;
        this.lostListeners.forEach((f) => f());
        await this.sb!.auth.signOut({ scope: 'local' });
      } finally {
        setTimeout(() => (this.checking = false), 5000);
      }
    })();
  }
  onAuthLost(cb: () => void) {
    this.lostListeners.add(cb);
    return () => {
      this.lostListeners.delete(cb);
    };
  }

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
    email = email.trim().toLowerCase();
    let { error } = await this.client.auth.signInWithPassword({ email, password });
    // phones sometimes add a space after a suggested word: try again without it
    if (error && /invalid login credentials/i.test(error.message) && password.trim() !== password) {
      ({ error } = await this.client.auth.signInWithPassword({ email, password: password.trim() }));
    }
    if (error) {
      const msg = /invalid login credentials/i.test(error.message)
        ? 'That email and password don’t match. Check for a typo or a saved password your phone filled in, or tap “Forgot password?” to set a new one.'
        : /email not confirmed/i.test(error.message)
          ? 'This account isn’t confirmed yet. Tap the link in the email from Supabase, then sign in.'
          : error.message;
      throw new BackendError(msg, 'rejected');
    }
  }

  async signUp(email: string, password: string, username: string, displayName: string) {
    const { data, error } = await this.client.auth.signUp({
      email,
      password,
      // the confirmation link comes back to this app (not the project's default address)
      options: {
        data: { username: username.toLowerCase(), display_name: displayName },
        emailRedirectTo: typeof location !== 'undefined' ? `${location.origin}/` : undefined,
      },
    });
    if (error) throw new BackendError(error.message, 'rejected');
    return { needsConfirmation: !data.session };
  }

  async resetPassword(email: string) {
    const { error } = await this.client.auth.resetPasswordForEmail(email, { redirectTo: `${location.origin}/?reset=1` });
    if (error) throw new BackendError(error.message, 'rejected');
  }

  async setPassword(password: string) {
    const { error } = await this.client.auth.updateUser({ password });
    if (error) throw new BackendError(error.message, 'rejected');
  }

  onPasswordRecovery(cb: () => void) {
    if (!this.sb) return () => {};
    const { data } = this.sb.auth.onAuthStateChange((e) => {
      if (e === 'PASSWORD_RECOVERY') cb();
    });
    return () => data.subscription.unsubscribe();
  }

  async signOut() {
    // this device only: signing out here shouldn't sign you out on your other devices
    await this.client.auth.signOut({ scope: 'local' });
  }

  async usernameProblem(username: string) {
    const { data, error } = await this.client.rpc('username_problem', { u: username });
    if (error) throw classify(error);
    return (data as string | null) ?? null;
  }

  async setDisplayName(name: string) {
    const { data } = await this.client.auth.getUser();
    if (!data.user) throw new BackendError('Sign in again first.', 'auth');
    const { error } = await this.client.from('profiles').update({ display_name: name.trim() }).eq('id', data.user.id);
    if (error) throw classify(error);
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

  async savePushSubscription(sub: { endpoint: string; p256dh: string; auth: string; userAgent: string }) {
    const { error } = await this.client.rpc('save_push_subscription', {
      p_endpoint: sub.endpoint, p_p256dh: sub.p256dh, p_auth: sub.auth, p_user_agent: sub.userAgent,
    });
    if (error) throw classify(error);
  }

  async removePushSubscription(endpoint: string) {
    const { error } = await this.client.from('push_subscriptions').delete().eq('endpoint', endpoint);
    if (error) throw classify(error);
  }

  async notifications(limit: number) {
    const { data, error } = await this.client
      .from('notifications')
      .select('id, kind, title, body, route, created_at, read_at')
      .order('created_at', { ascending: false })
      .limit(limit);
    if (error) throw classify(error);
    return (data ?? []) as AppNotification[];
  }

  async unreadCount() {
    const { count, error } = await this.client.from('notifications').select('id', { count: 'exact', head: true }).is('read_at', null);
    if (error) throw classify(error);
    return count ?? 0;
  }

  async markRead(ids: string[] | 'all') {
    let q = this.client.from('notifications').update({ read_at: new Date().toISOString() }).is('read_at', null);
    if (ids !== 'all') q = q.in('id', ids);
    const { error } = await q;
    if (error) throw classify(error);
  }

  private noPullAll = false;
  async pullAll(since: Record<string, string | null>, afterDeletion: number, limit: number) {
    if (this.noPullAll) return null;
    const { data, error } = await this.client.rpc('sync_pull', { p_since: since, p_after_deletion: afterDeletion, p_limit: limit });
    if (error) {
      // the server doesn't have it yet: fall back for this session
      if (error.code === 'PGRST202' || /sync_pull/.test(error.message ?? '')) {
        this.noPullAll = true;
        return null;
      }
      throw classify(error);
    }
    return data as PullAll;
  }

  onRemoteChange(cb: () => void) {
    if (!this.sb) return () => {};
    const tables = ['folders', 'folder_members', 'notes', 'note_versions', 'entries', 'entry_items', 'media', 'note_dates',
      'whiteboards', 'entry_edits', 'sync_deletions', 'notifications', 'settings', 'link_folders', 'saved_links'];
    let ch = this.sb.channel('changes');
    for (const table of tables) {
      for (const event of ['INSERT', 'UPDATE'] as const) {
        ch = ch.on('postgres_changes' as never, { event, schema: 'public', table } as never, () => cb());
      }
    }
    ch.subscribe();
    // keep the realtime connection signed in as this person
    const sub = this.sb.auth.onAuthStateChange((_e, session) => {
      if (session?.access_token) void this.sb!.realtime.setAuth(session.access_token);
    });
    return () => {
      sub.data.subscription.unsubscribe();
      void this.sb!.removeChannel(ch);
    };
  }

  async vaultRow() {
    const { data, error } = await this.client.from('vaults').select('salt, wrapped_key, recovery_salt, wrapped_key_recovery').maybeSingle();
    if (error) throw classify(error);
    return data;
  }

  async gameArt(game: string) {
    const { data, error } = await this.client.from('game_art').select('art_id, png, version').eq('game', game);
    if (error) throw classify(error);
    return (data ?? []) as { art_id: string; png: string; version: number }[];
  }

  async saveGameArt(game: string, artId: string, png: string) {
    const { data, error } = await this.client
      .from('game_art')
      .upsert({ game, art_id: artId, png }, { onConflict: 'game,art_id' })
      .select('version')
      .single();
    if (error) throw classify(error);
    return (data as { version: number }).version;
  }

  async myRoles() {
    const { data, error } = await this.client.from('app_roles').select('role');
    if (error) throw classify(error);
    return (data ?? []).map((r: { role: string }) => r.role);
  }

  async rpc<T = unknown>(fn: string, args?: Record<string, unknown>) {
    const { data, error } = await this.client.rpc(fn, args ?? {});
    if (error) throw classify(error);
    return data as T;
  }

  async serverStatus() {
    const { data, error } = await this.client.rpc('db_size');
    if (error) throw classify(error);
    return { dbBytes: Number(data ?? 0) };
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
