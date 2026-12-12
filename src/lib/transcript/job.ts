// One transcript at a time, kept going while the person uses the rest of Kitt. Its progress is
// saved on the device as it goes, so if the phone puts Kitt to sleep (or it's closed), it
// carries on from the same spot when Kitt is opened again.
import { db } from '../db';
import type { Media } from '../../shared/types';
import type { Transcript, TranscriptMsg } from './layout';
import { mergeFrame } from './layout';

export type JobStatus = 'working' | 'paused' | 'done' | 'error';

export interface TranscriptJob {
  mediaIds: string[];
  folderId: string;
  status: JobStatus;
  done: number; // 0–1
  label: string;
  /** read so far / the result */
  messages: TranscriptMsg[];
  kind: Transcript['kind'];
  title?: string;
  error?: string;
  /** where it got to: which item, and how far into a video */
  item: number;
  videoT?: number;
  /** which reader a half-read video was being read by */
  reader?: 'chat' | 'general';
  /** the person has seen the finished result */
  seen?: boolean;
}

const KEY = 'kitt-transcript-job';
let job: TranscriptJob | null = load();
let stopper: AbortController | null = null;
let wake: { release(): Promise<void> } | null = null;
const listeners = new Set<() => void>();

function load(): TranscriptJob | null {
  try {
    const j = JSON.parse(localStorage.getItem(KEY) ?? 'null') as TranscriptJob | null;
    // one that was mid-way when Kitt closed: paused until it's continued
    if (j && j.status === 'working') j.status = 'paused';
    return j;
  } catch {
    return null;
  }
}

function save() {
  try {
    if (job) localStorage.setItem(KEY, JSON.stringify(job));
    else localStorage.removeItem(KEY);
  } catch {
    /* storage full or private mode: it just won't survive a restart */
  }
}

function set(patch: Partial<TranscriptJob> | null) {
  job = patch === null ? null : ({ ...(job as TranscriptJob), ...patch } as TranscriptJob);
  save();
  listeners.forEach((l) => l());
}

// the transcript sheet is open (the bar at the bottom hides meanwhile)
let viewing = false;
export function setViewing(on: boolean) {
  viewing = on;
  listeners.forEach((l) => l());
}
export const isViewing = () => viewing;

export const transcriptJob = {
  get: () => job,
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
};

// keep the screen on while reading (a sleeping phone stops Kitt); ask again when it comes back
async function holdAwake(on: boolean) {
  try {
    if (on && !wake && document.visibilityState === 'visible') {
      wake = await (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<{ release(): Promise<void> }> } }).wakeLock?.request('screen') ?? null;
    } else if (!on && wake) {
      await wake.release();
      wake = null;
    }
  } catch {
    wake = null;
  }
}
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    wake = null; // the system lets go of it when hidden
    if (job?.status === 'working') void holdAwake(true);
  });
}

async function tellDone(text: string) {
  // only needed when Kitt isn't on screen (otherwise the bar shows it)
  if (document.visibilityState === 'visible' || typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  try {
    const reg = await navigator.serviceWorker?.getRegistration();
    await reg?.showNotification('Transcript ready', { body: text, tag: 'kitt-transcript', icon: '/icon-192.png' });
  } catch {
    /* fine */
  }
}

async function sourceOf(m: Media): Promise<Blob | null> {
  const { media } = await import('../app');
  if (m.type === 'video') return media.originalBlob(m);
  // the original (sharpest) when it's a kind every browser can open, else the large copy
  if (/^image\/(png|jpeg|webp)$/.test(m.mime)) {
    const orig = await media.originalBlob(m).catch(() => null);
    if (orig) return orig;
  }
  const url = (await media.displaySrc(m, 'large')) ?? (await media.originalSrc(m));
  if (!url) return null;
  try {
    return await (await fetch(url)).blob();
  } catch {
    return null;
  }
}

async function run() {
  if (!job) return;
  stopper = new AbortController();
  const signal = stopper.signal;
  void holdAwake(true);
  try {
    const { readImage, readVideo } = await import('./read');
    const { readChatImage, readChatVideo, joinPieces } = await import('./chat');
    const items = (await db.media.bulkGet(job.mediaIds)).filter(Boolean) as Media[];
    if (items.length === 0) throw new Error('That photo or video was deleted.');
    for (let i = job.item; i < items.length; i++) {
      const m = items[i];
      const n = items.length;
      const progress = (p: { done: number; label: string }) =>
        !signal.aborted && set({ done: (i + p.done) / n, label: n > 1 ? `${p.label} — ${i + 1} of ${n}` : p.label });
      const blob = await sourceOf(m);
      if (!blob) throw new Error('This photo or video isn’t on this device yet. Try again when you’re online.');
      let t: Transcript | null = null;
      // when it was sent: "Yesterday", "Monday" and bare times on screen count from then
      const today = new Date(m.created_at || Date.now());
      if (m.type === 'video') {
        const before = job.messages;
        // a chat recording is read bubble by bubble; anything else by the general reader
        if (job.reader !== 'general') {
          t = await readChatVideo(blob, today, progress, signal, job.videoT ?? 0, (p) => {
            set({ videoT: p.t, reader: 'chat', messages: joinPieces(before, p.messages) });
          });
          if (t) set({ messages: joinPieces(before, t.messages), videoT: undefined, reader: undefined });
        }
        if (!t) {
          set({ reader: 'general' });
          t = await readVideo(blob, progress, signal, job.videoT !== undefined ? { t: job.videoT, messages: [] } : undefined, (p) => {
            // saved as it goes: everything read so far, and where in the video it got to
            set({ videoT: p.t, messages: mergeFrame(before, p.messages) });
          });
          // the video's own messages, stitched onto what came before it
          const merged = mergeFrame(before, t.messages);
          set({ messages: merged, videoT: undefined, reader: undefined });
          t = { ...t, title: undefined };
        }
      } else {
        t = await readChatImage(blob, today, progress);
        if (t) set({ messages: joinPieces(job.messages, t.messages) });
        else {
          t = await readImage(blob, progress);
          set({ messages: mergeFrame(job.messages, t.messages) });
        }
      }
      set({
        item: i + 1,
        kind: t.kind === 'conversation' ? 'conversation' : job.kind,
        title: job.title ?? t.title,
      });
    }
    const final = job.messages.filter((x) => job!.kind !== 'conversation' || x.side !== 'center' || x.kind === 'date');
    set({ status: 'done', done: 1, label: 'Done', messages: final, seen: false });
    void tellDone(`${final.length} message${final.length === 1 ? '' : 's'} read. Open Kitt to look it over.`);
  } catch (e) {
    if ((e as Error).name === 'AbortError') return;
    set({ status: 'error', error: (e as Error).message || 'The text couldn’t be read.' });
  } finally {
    void holdAwake(false);
    const { releaseReader } = await import('./read');
    void releaseReader();
  }
}

/** Starts reading these photos/videos (one transcript at a time). */
export function startTranscript(items: Media[], folderId: string): string | null {
  if (job && (job.status === 'working' || job.status === 'paused')) return 'Another transcript is still being read. Finish or stop it first.';
  // a fresh start: nothing carried over from an earlier transcript
  job = null;
  set({
    mediaIds: items.map((m) => m.id),
    folderId,
    status: 'working',
    done: 0,
    label: 'Starting…',
    messages: [],
    kind: 'text',
    item: 0,
  } as TranscriptJob);
  void run();
  return null;
}

/** Carries on with a paused transcript (Kitt was closed or put to sleep). */
export function continueTranscript() {
  if (!job || job.status !== 'paused') return;
  set({ status: 'working', label: 'Carrying on…' });
  void run();
}

export function stopTranscript() {
  stopper?.abort();
  set(null);
}

/** Keeps the person's fixes (tidied messages) with the finished transcript. */
export function editTranscript(messages: TranscriptMsg[]) {
  if (job) set({ messages, seen: true });
}

export function finishTranscript() {
  set(null);
}

export function markSeen() {
  if (job?.status === 'done' && !job.seen) set({ seen: true });
}
