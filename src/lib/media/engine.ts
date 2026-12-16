// Background media work: process originals into display copies, upload them,
// fetch other devices' media for viewing (and keep it for offline), and clean up.
import { mediaStore, type MediaStore } from '../../services/mediaStore';
import { BackendError } from '../../services/backend';
import type { DisplaySize, Media, Op, Prefs } from '../../shared/types';
import type { LocalDb, StoredBlob } from '../db';
import { commit, type SyncEngine } from '../sync';
import { canShowAvif, processMedia } from './process';

type Listener = () => void;

export interface MediaStatus {
  working: number; // items being processed or waiting to upload
  failed: number;
  lastError: string | null;
}

const backoff = (attempts: number) => Math.min(10 * 60_000, 5_000 * 2 ** Math.min(attempts, 7));

export class MediaEngine {
  status: MediaStatus = { working: 0, failed: 0, lastError: null };
  private listeners = new Set<Listener>();
  private running = false;
  private again = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private signed = new Map<string, { url: string; until: number }>();
  private pendingSign = new Map<string, ((ok: boolean) => void)[]>();
  private signTimer: ReturnType<typeof setTimeout> | null = null;
  private objectUrls = new Map<string, string>();
  private gcDone = false;
  getPrefs: () => Prefs = () => ({});
  onError: (msg: string) => void = () => {};
  /** Encrypts/decrypts the files of photos and videos in locked notes (the vault). */
  crypt: { isOpen: boolean; sealBytes(b: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>>; openBytes(b: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> } | null = null;

  /** A sealed file from storage, opened (null while locked). */
  private async openFile(url: string, type: string): Promise<Blob | null> {
    if (!this.crypt?.isOpen) return null;
    const res = await fetch(url);
    if (!res.ok) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    return new Blob([await this.crypt.openBytes(bytes)], { type });
  }

  constructor(
    private d: LocalDb,
    private sync: SyncEngine,
    private store: MediaStore = mediaStore,
  ) {}

  subscribe = (l: Listener) => {
    this.listeners.add(l);
    return () => {
      this.listeners.delete(l);
    };
  };
  getStatus = () => this.status;
  private set(p: Partial<MediaStatus>) {
    this.status = { ...this.status, ...p };
    this.listeners.forEach((l) => l());
  }

  kick(delay = 100) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.run(), delay);
  }

  /** Save the original of a just-sent attachment and queue its processing. */
  async addOriginal(media: { id: string; original_name: string }, blob: Blob) {
    const now = new Date().toISOString();
    await this.d.transaction('rw', this.d.blobs, this.d.media_jobs, async () => {
      await this.d.blobs.put({ media_id: media.id, name: media.original_name, kind: 'original', blob, rev: 0, uploaded: false, savedAt: now });
      await this.d.media_jobs.put({ media_id: media.id, stage: 'process', attempts: 0, nextAt: 0 });
    });
    this.kick(0);
  }

  /** Queue fresh display copies for my own media (after a quality change, say). */
  async regenerate(ids: string[]) {
    await this.d.media_jobs.bulkPut(ids.map((media_id) => ({ media_id, stage: 'regenerate' as const, attempts: 0, nextAt: 0 })));
    this.kick(0);
  }

  /** Copied versions: copy the stored files, and show local copies straight away. */
  async addCopies(copies: { id: string; from: string }[]) {
    if (!copies.length) return;
    const now = new Date().toISOString();
    await this.d.transaction('rw', this.d.blobs, this.d.media_jobs, async () => {
      for (const c of copies) {
        const local = await this.d.blobs.where('media_id').equals(c.from).toArray();
        // display copies are reused as they are; a local original still waiting to upload is copied too
        await this.d.blobs.bulkPut(local.map((b) => ({ ...b, media_id: c.id, uploaded: b.kind === 'display' ? true : b.uploaded, savedAt: now })));
        await this.d.media_jobs.put({ media_id: c.id, stage: 'copy', from: c.from, attempts: 0, nextAt: 0 });
      }
    });
    this.kick(0);
  }

  /** Copies the server made when I left a shared folder: fetch their files into my storage. */
  async adoptCopies(userId: string) {
    const rows = await this.d.media.filter((m) => !!m.copy_of && m.uploader_id === userId && m.status !== 'ready').toArray();
    const fresh = [];
    for (const m of rows) if (!(await this.d.media_jobs.get(m.id))) fresh.push(m);
    if (!fresh.length) return;
    await this.d.media_jobs.bulkPut(fresh.map((m) => ({ media_id: m.id, stage: 'copy' as const, from: m.copy_of!, attempts: 0, nextAt: 0 })));
    this.kick(0);
  }

  async run() {
    if (this.running) {
      this.again = true;
      return;
    }
    this.running = true;
    try {
      const loop = async () => {
        do {
          this.again = false;
          await this.runOnce();
        } while (this.again);
      };
      // the installed app and a browser tab share one queue: only one works on it
      const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
      if (locks?.request) {
        await locks.request('notes-media', { ifAvailable: true }, async (lock) => {
          if (lock) await loop();
          else this.kick(15_000); // the other window is busy; look again later
        });
      } else {
        await loop();
      }
    } finally {
      this.running = false;
    }
  }

  /** Try everything waiting right now (from the Settings queue view). */
  async retryNow() {
    const jobs = await this.d.media_jobs.toArray();
    await this.d.media_jobs.bulkPut(jobs.map((j) => ({ ...j, nextAt: 0 })));
    this.set({ lastError: null });
    this.kick(0);
  }

  private async runOnce() {
    const now = Date.now();
    const jobs = await this.d.media_jobs.toArray();
    this.set({ working: jobs.length, failed: jobs.filter((j) => j.attempts > 0).length });
    let next = Infinity;
    for (const job of jobs.sort((a, b) => a.nextAt - b.nextAt)) {
      if (job.nextAt > now) {
        next = Math.min(next, job.nextAt);
        continue;
      }
      try {
        const done = job.stage === 'copy' ? await this.copyStep(job.media_id, job.from!) : await this.step(job.media_id, job.stage);
        if (done === 'wait') next = Math.min(next, Date.now() + 3000);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        const network = e instanceof BackendError && e.kind !== 'rejected';
        await this.d.media_jobs.update(job.media_id, { attempts: job.attempts + 1, nextAt: Date.now() + backoff(job.attempts), error: msg });
        this.set({ lastError: msg });
        if (!network && job.attempts === 2) this.onError(`A photo or video couldn't be ${job.stage === 'upload' ? 'uploaded' : 'prepared'}: ${msg}`);
        next = Math.min(next, Date.now() + backoff(job.attempts));
      }
    }
    const left = await this.d.media_jobs.toArray();
    this.set({ working: left.length, failed: left.filter((j) => j.attempts > 0).length });
    if (left.length === 0 && !this.gcDone && this.online()) await this.collectGarbage();
    if (next !== Infinity) this.kick(Math.max(500, next - Date.now()));
  }

  private online() {
    return typeof navigator === 'undefined' || navigator.onLine !== false;
  }

  /** Does the outbox still hold changes for this media row? (upload must wait for them) */
  private async rowPending(mediaId: string) {
    const items = await this.d.outbox.toArray();
    return items.some((i) => i.ops.some((o) => o.t === 'media' && (o.op === 'delete' ? o.id === mediaId : o.row.id === mediaId)));
  }

  private async step(mediaId: string, stage: 'process' | 'upload' | 'regenerate'): Promise<'done' | 'wait'> {
    const d = this.d;
    const m = await d.media.get(mediaId);
    if (!m) {
      // the message was deleted or refused by the server
      await d.media_jobs.delete(mediaId);
      await d.blobs.where('media_id').equals(mediaId).delete();
      return 'done';
    }

    if (stage === 'process' || stage === 'regenerate') {
      let original = (await d.blobs.get([mediaId, m.original_name]))?.blob;
      if (!original) {
        if (stage === 'process') throw new Error('The original file is missing on this device');
        if (!this.online()) return 'wait';
        const urls = await this.store.readUrls([mediaId], true);
        const url = urls[mediaId]?.[m.original_name];
        if (!url) throw new Error('Original not found in storage');
        let res: Response;
        try {
          res = await fetch(url);
        } catch (e) {
          throw new BackendError(`Couldn't reach storage (${String(e)})`, 'network');
        }
        if (!res.ok) throw new BackendError(`Download failed (${res.status})`, 'network');
        if (m.sealed) {
          if (!this.crypt?.isOpen) return 'wait';
          original = new Blob([await this.crypt.openBytes(new Uint8Array(await res.arrayBuffer()))], { type: m.mime });
        } else original = await res.blob();
      }
      const rev = (m.display?.rev ?? 0) + (stage === 'regenerate' ? 1 : 0);
      const quality = this.getPrefs().imageQuality ?? 'standard';
      let out: Awaited<ReturnType<typeof processMedia>>;
      try {
        out = await processMedia(original, { type: m.type, mime: m.mime, name: m.original_name, rev }, quality);
      } catch (e) {
        // a file this device can't read still gets uploaded: the original is kept,
        // it just has no preview (download works from the viewer)
        const msg = e instanceof Error ? e.message : String(e);
        if (!/UNDECODABLE|can't be read|Timed out reading/.test(msg)) throw e;
        out = { files: [], patch: { display: { rev }, width: null, height: null, duration_ms: null, placeholder: null, lossless: false, display_bytes: 0 } };
      }
      const now = new Date().toISOString();
      await d.transaction('rw', d.blobs, async () => {
        // old display copies of this item go; the new ones replace them
        await d.blobs.where('media_id').equals(mediaId).filter((b) => b.kind === 'display').delete();
        await d.blobs.bulkPut(out.files.map((f): StoredBlob => ({ media_id: mediaId, name: f.name, kind: 'display', blob: f.blob, rev, uploaded: false, savedAt: now })));
      });
      const ops: Op[] = [{ t: 'media', op: 'update', row: { id: mediaId, ...out.patch } }];
      await commit(d, ops, crypto.randomUUID());
      this.sync.kick();
      await d.media_jobs.put({ media_id: mediaId, stage: 'upload', attempts: 0, nextAt: 0 });
      // regenerating someone's media that has no local original: drop the download afterwards
      stage = 'upload';
    }

    // upload: needs the network and the row on the server first
    if (!this.online()) return 'wait';
    if (await this.rowPending(mediaId)) {
      this.sync.kick(0);
      return 'wait';
    }
    const local = await d.blobs.where('media_id').equals(mediaId).filter((b) => !b.uploaded).toArray();
    // a locked note's files are encrypted first, so they need the vault open
    if (local.length && m.sealed && !this.crypt?.isOpen) return 'wait';
    if (local.length) {
      // display copies first so other devices can show something sooner
      local.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'display' ? -1 : 1));
      const urls = await this.store.uploadUrls(mediaId, local.map((b) => b.name));
      for (const b of local) {
        const url = urls[b.name];
        if (!url) throw new Error(`No upload link for ${b.name}`);
        let res: Response;
        try {
          const body = m.sealed ? new Blob([await this.crypt!.sealBytes(new Uint8Array(await b.blob.arrayBuffer()))]) : b.blob;
          res = await fetch(url, { method: 'PUT', body, headers: { 'Content-Type': m.sealed ? 'application/octet-stream' : b.blob.type || 'application/octet-stream' } });
        } catch (e) {
          throw new BackendError(`Couldn't reach storage (${String(e)})`, 'network');
        }
        if (!res.ok) throw new BackendError(`Upload failed (${res.status})`, res.status >= 500 ? 'network' : 'rejected');
        // kept safe in storage; frees space here (a locked photo's copies aren't kept readable here either)
        if (b.kind === 'original' || m.sealed) await d.blobs.delete([mediaId, b.name]);
        else await d.blobs.update([mediaId, b.name], { uploaded: true });
      }
    }
    const fresh = await d.media.get(mediaId);
    if (fresh && fresh.status !== 'ready') {
      await commit(d, [{ t: 'media', op: 'update', row: { id: mediaId, status: 'ready' } }], crypto.randomUUID());
      this.sync.kick();
    }
    await d.media_jobs.delete(mediaId);
    return 'done';
  }

  private async copyStep(mediaId: string, from: string): Promise<'done' | 'wait'> {
    const d = this.d;
    const m = await d.media.get(mediaId);
    if (!m) {
      await d.media_jobs.delete(mediaId);
      await d.blobs.where('media_id').equals(mediaId).delete();
      return 'done';
    }
    const src = await d.media.get(from);
    const kept = m.copy_of === from; // kept after leaving a folder: the source is on the server only
    if (!src && !kept) {
      // the source went before its files could be copied
      throw new BackendError('The photo or video it was copied from was deleted', 'rejected');
    }
    // the source must be fully stored, and both rows on the server
    if (src && (src.status !== 'ready' || (await d.media_jobs.get(from)))) return 'wait';
    if (!this.online()) return 'wait';
    if ((await this.rowPending(mediaId)) || (await this.rowPending(from))) {
      this.sync.kick(0);
      return 'wait';
    }
    await this.store.copy(from, mediaId);
    // the copied original is stored now; a local copy of it isn't needed
    await d.blobs.where('media_id').equals(mediaId).filter((b) => b.kind === 'original').delete();
    await d.blobs.where('media_id').equals(mediaId).modify({ uploaded: true });
    if (m.status !== 'ready') {
      await commit(d, [{ t: 'media', op: 'update', row: { id: mediaId, status: 'ready' } }], crypto.randomUUID());
      this.sync.kick();
    }
    await d.media_jobs.delete(mediaId);
    return 'done';
  }

  async collectGarbage() {
    try {
      let more = true;
      for (let i = 0; more && i < 10; i++) more = await this.store.collectGarbage();
      this.gcDone = true;
      // forget local copies of media that no longer exist
      const ids = new Set(await this.d.media.toCollection().primaryKeys());
      const jobs = new Set(await this.d.media_jobs.toCollection().primaryKeys());
      await this.d.blobs.filter((b) => !ids.has(b.media_id) && !jobs.has(b.media_id)).delete();
    } catch {
      /* try again next session */
    }
  }

  /** After deletions, files can be removed from storage again. */
  markDirty() {
    this.gcDone = false;
    this.kick(2000);
  }

  // -------------------------------------------------------------------------
  // Showing media

  private async signedUrl(m: Media, name: string, original = false): Promise<string | null> {
    const key = `${m.id}/${name}/${m.display?.rev ?? 0}`;
    const hit = this.signed.get(key);
    if (hit && hit.until > Date.now()) return hit.url;
    if (original) {
      const urls = await this.store.readUrls([m.id], true);
      const url = urls[m.id]?.[name];
      if (url) this.signed.set(key, { url, until: Date.now() + 5 * 3600_000 });
      return url ?? null;
    }
    // batch display requests made in the same moment into one call
    await new Promise<boolean>((resolve) => {
      const list = this.pendingSign.get(m.id) ?? [];
      list.push(resolve);
      this.pendingSign.set(m.id, list);
      if (!this.signTimer) this.signTimer = setTimeout(() => void this.flushSign(), 30);
    });
    return this.signed.get(key)?.url ?? null;
  }

  private async flushSign() {
    this.signTimer = null;
    const batch = new Map(this.pendingSign);
    this.pendingSign.clear();
    const ids = [...batch.keys()];
    try {
      const rows = await this.d.media.bulkGet(ids);
      const urls = await this.store.readUrls(ids);
      for (const m of rows) {
        if (!m) continue;
        for (const [name, url] of Object.entries(urls[m.id] ?? {})) {
          this.signed.set(`${m.id}/${name}/${m.display?.rev ?? 0}`, { url, until: Date.now() + 5 * 3600_000 });
        }
      }
    } catch {
      /* shown as unavailable; retried on next view */
    }
    for (const list of batch.values()) list.forEach((r) => r(true));
  }

  private objectUrl(key: string, blob: Blob) {
    let u = this.objectUrls.get(key);
    if (!u) {
      u = URL.createObjectURL(blob);
      this.objectUrls.set(key, u);
    }
    return u;
  }

  /** Best file name for a display size on this browser. */
  async displayName(m: Media, size: DisplaySize): Promise<string | null> {
    const order: DisplaySize[] = size === 'large' ? ['large', 'medium', 'thumb'] : size === 'medium' ? ['medium', 'large', 'thumb'] : ['thumb', 'medium'];
    const avif = await canShowAvif();
    for (const s of order) {
      const files = m.display?.[s]?.files;
      if (!files) continue;
      const f = (avif && files.avif) || files.webp || files.avif;
      if (f) return f.name;
    }
    return null;
  }

  /**
   * A URL to show a display copy: from this device if we have it, otherwise
   * downloaded (and kept for offline). Before processing finishes, the original.
   */
  async displaySrc(m: Media, size: DisplaySize): Promise<string | null> {
    const d = this.d;
    const rev = m.display?.rev ?? 0;
    const name = await this.displayName(m, size);
    if (name) {
      const local = await d.blobs.get([m.id, name]);
      if (local && local.rev === rev) return this.objectUrl(`${m.id}/${name}/${rev}`, local.blob);
      const key = `${m.id}/${name}/${rev}`;
      if (m.sealed) {
        // opened in memory only, while unlocked
        if (this.objectUrls.has(key)) return this.objectUrls.get(key)!;
        if (m.status !== 'ready' || !this.online()) return null;
        const url = await this.signedUrl(m, name);
        const blob = url ? await this.openFile(url, name.endsWith('.avif') ? 'image/avif' : 'image/webp').catch(() => null) : null;
        return blob ? this.objectUrl(key, blob) : null;
      }
      if (m.status === 'ready' && this.online()) {
        const url = await this.signedUrl(m, name);
        if (!url) return null;
        try {
          const res = await fetch(url);
          if (!res.ok) return null;
          const blob = await res.blob();
          await d.blobs.put({ media_id: m.id, name, kind: 'display', blob, rev, uploaded: true, savedAt: new Date().toISOString() });
          return this.objectUrl(`${m.id}/${name}/${rev}`, blob);
        } catch {
          return url;
        }
      }
    }
    // not processed yet: show the original if it is still on this device
    if (m.type === 'image') {
      const orig = await d.blobs.get([m.id, m.original_name]);
      if (orig) return this.objectUrl(`${m.id}/${m.original_name}`, orig.blob);
    }
    return null;
  }

  /** URL of the original (for videos and "view original"). */
  async originalSrc(m: Media): Promise<string | null> {
    const orig = await this.d.blobs.get([m.id, m.original_name]);
    if (orig) return this.objectUrl(`${m.id}/${m.original_name}`, orig.blob);
    if (m.status !== 'ready' || !this.online()) return null;
    if (m.sealed) {
      const key = `${m.id}/${m.original_name}`;
      if (this.objectUrls.has(key)) return this.objectUrls.get(key)!;
      const blob = await this.originalBlob(m);
      return blob ? this.objectUrl(key, blob) : null;
    }
    return this.signedUrl(m, m.original_name, true);
  }

  /** The original file itself, for exports: from this device, or downloaded. */
  async originalBlob(m: Media): Promise<Blob | null> {
    const orig = await this.d.blobs.get([m.id, m.original_name]);
    if (orig) return orig.blob;
    if (m.status !== 'ready' || !this.online()) return null;
    const url = await this.signedUrl(m, m.original_name, true);
    if (!url) return null;
    if (m.sealed) return this.openFile(url, m.mime);
    const r = await fetch(url);
    return r.ok ? r.blob() : null;
  }

  /** Forgets opened locked photos (when the vault locks). */
  forgetOpened(isSealed: (mediaId: string) => boolean) {
    for (const [key, url] of this.objectUrls) {
      if (!isSealed(key.split('/')[0])) continue;
      URL.revokeObjectURL(url);
      this.objectUrls.delete(key);
    }
  }
}
