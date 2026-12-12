// Every frame of a video, one after another: decoded directly (WebCodecs) where the browser
// can, which works even while Kitt isn't on screen; otherwise by stepping a video element.
import { createFile, DataStream, Endianness, MP4BoxBuffer } from 'mp4box';

export type FrameFn = (frame: CanvasImageSource, w: number, h: number, t: number) => Promise<void> | void;

interface Sample {
  data?: Uint8Array;
  cts: number;
  duration: number;
  timescale: number;
  is_sync: boolean;
}

/** Decodes every frame from `from` (seconds). Resolves false if this way can't be used. */
async function decoded(blob: Blob, from: number, onFrame: FrameFn, signal?: AbortSignal): Promise<boolean> {
  if (typeof VideoDecoder === 'undefined' || typeof EncodedVideoChunk === 'undefined') return false;
  const ab = await blob.arrayBuffer();
  const file = createFile();
  const samples: Sample[] = [];
  type Info = { id: number; codec: string; width: number; height: number; matrix?: ArrayLike<number> };
  const found: { info?: Info } = {};
  file.onReady = (movie: { videoTracks: { id: number; codec: string; video?: { width: number; height: number }; track_width: number; track_height: number; matrix?: ArrayLike<number> }[] }) => {
    const tr = movie.videoTracks[0];
    if (!tr) return;
    found.info = { id: tr.id, codec: tr.codec, width: tr.video?.width ?? tr.track_width, height: tr.video?.height ?? tr.track_height, matrix: tr.matrix };
    file.setExtractionOptions(tr.id, null, { nbSamples: 1000 });
    file.start();
  };
  file.onSamples = (_id: number, _u: unknown, s: Sample[]) => {
    samples.push(...s);
  };
  try {
    file.appendBuffer(MP4BoxBuffer.fromArrayBuffer(ab, 0), true);
    file.flush();
  } catch {
    return false;
  }
  const tr = found.info;
  if (!tr || samples.length === 0) return false;
  // a turned video (the player turns it; drawing frames here wouldn't)
  const mx = tr.matrix ? Array.from(tr.matrix) : null;
  if (mx && (mx[0] !== 65536 || mx[4] !== 65536)) return false;
  // the codec's setup bytes
  let description: Uint8Array | undefined;
  try {
    const trak = (file as unknown as { getTrackById(id: number): { mdia: { minf: { stbl: { stsd: { entries: Record<string, { write(s: DataStream): void }>[] } } } } } }).getTrackById(tr.id);
    for (const entry of trak.mdia.minf.stbl.stsd.entries) {
      const box = entry.avcC || entry.hvcC || entry.vpcC || entry.av1C;
      if (box) {
        const stream = new DataStream(undefined, 0, Endianness.BIG_ENDIAN);
        box.write(stream);
        description = new Uint8Array(stream.buffer as ArrayBuffer, 8);
        break;
      }
    }
  } catch {
    /* some codecs don't need it */
  }
  const config: VideoDecoderConfig = { codec: tr.codec, codedWidth: tr.width, codedHeight: tr.height, ...(description ? { description } : {}) };
  try {
    if (!(await VideoDecoder.isConfigSupported(config)).supported) return false;
  } catch {
    return false;
  }
  const out: VideoFrame[] = [];
  let failed: Error | null = null;
  let wake: (() => void) | null = null;
  const decoder = new VideoDecoder({
    output: (f) => {
      out.push(f);
      wake?.();
    },
    error: (e) => {
      failed = e as Error;
      wake?.();
    },
  });
  decoder.configure(config);
  // start at the last key frame before `from`
  let start = 0;
  for (let i = 0; i < samples.length; i++) if (samples[i].is_sync && samples[i].cts / samples[i].timescale <= from) start = i;
  let delivered = 0;
  const drain = async () => {
    while (out.length) {
      const f = out.shift()!;
      try {
        const t = f.timestamp / 1e6;
        if (t >= from - 1e-3) {
          delivered++;
          await onFrame(f, f.displayWidth, f.displayHeight, t);
        }
      } finally {
        f.close();
      }
    }
  };
  const waitOut = () => new Promise<void>((res) => {
    wake = () => {
      wake = null;
      res();
    };
    setTimeout(() => wake?.(), 50);
  });
  try {
    for (let i = start; i < samples.length; i++) {
      if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
      if (failed) throw failed;
      const s = samples[i];
      decoder.decode(new EncodedVideoChunk({ type: s.is_sync ? 'key' : 'delta', timestamp: (s.cts * 1e6) / s.timescale, duration: (s.duration * 1e6) / s.timescale, data: s.data! }));
      s.data = undefined;
      while (decoder.decodeQueueSize > 6 || out.length > 2) {
        await drain();
        if (decoder.decodeQueueSize > 6) await waitOut();
        if (failed) throw failed;
      }
      await drain();
    }
    await decoder.flush();
    await drain();
  } catch (e) {
    for (const f of out) f.close();
    if ((e as Error).name === 'AbortError') throw e;
    // nothing came out at all: let the other way try
    if (delivered === 0) return false;
    throw e;
  } finally {
    if (decoder.state !== 'closed') decoder.close();
  }
  return true;
}

const loaded = (v: HTMLVideoElement) =>
  new Promise<void>((res, rej) => {
    const fail = () => rej(new Error('This video can’t be played on this device.'));
    const t = setTimeout(fail, 30000);
    v.onloadeddata = () => {
      clearTimeout(t);
      res();
    };
    v.onerror = () => {
      clearTimeout(t);
      fail();
    };
  });

/** Steps through a video element instead (slower). */
async function stepped(blob: Blob, from: number, onFrame: FrameFn, signal?: AbortSignal, step = 1 / 30) {
  const url = URL.createObjectURL(blob);
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.src = url;
  try {
    await loaded(v);
    const dur = Number.isFinite(v.duration) ? v.duration : 0;
    const seek = (t: number) =>
      new Promise<void>((res, rej) => {
        v.addEventListener('seeked', () => res(), { once: true });
        v.addEventListener('error', () => rej(new Error('This video can’t be played on this device.')), { once: true });
        v.currentTime = t;
      });
    for (let t = from; t <= dur + 1e-3; t += step) {
      if (signal?.aborted) throw new DOMException('Stopped', 'AbortError');
      const at = Math.min(t, Math.max(0, dur - 0.02));
      await seek(at);
      await onFrame(v, v.videoWidth, v.videoHeight, at);
    }
  } finally {
    v.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}

export async function eachFrame(blob: Blob, from: number, onFrame: FrameFn, signal?: AbortSignal): Promise<'decoded' | 'stepped'> {
  if ((globalThis as { __kittNoDecoder?: boolean }).__kittNoDecoder !== true && (await decoded(blob, from, onFrame, signal))) return 'decoded';
  await stepped(blob, from, onFrame, signal);
  return 'stepped';
}

/** A few frames spread through the video, small and grey, plus its size and length. */
export async function sampleFrames(blob: Blob, count: number, w: number): Promise<{ frames: Uint8Array[]; h: number; vw: number; vh: number; dur: number; first: HTMLCanvasElement }> {
  const url = URL.createObjectURL(blob);
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  v.src = url;
  try {
    await loaded(v);
    const dur = Number.isFinite(v.duration) ? v.duration : 0;
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    const h = Math.round((vh * w) / vw);
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d', { willReadFrequently: true })!;
    const first = document.createElement('canvas');
    first.width = vw;
    first.height = vh;
    const frames: Uint8Array[] = [];
    for (let i = 0; i < count; i++) {
      const t = Math.min(dur - 0.02, (dur * i) / Math.max(1, count - 1));
      await new Promise<void>((res) => {
        const to = setTimeout(res, 5000);
        v.addEventListener('seeked', () => (clearTimeout(to), res()), { once: true });
        v.currentTime = Math.max(0, t);
      });
      if (i === 0) first.getContext('2d')!.drawImage(v, 0, 0);
      ctx.drawImage(v, 0, 0, w, h);
      const d = ctx.getImageData(0, 0, w, h).data;
      const g = new Uint8Array(w * h);
      for (let k = 0; k < w * h; k++) g[k] = (d[k * 4] * 3 + d[k * 4 + 1] * 6 + d[k * 4 + 2]) / 10;
      frames.push(g);
    }
    return { frames, h, vw, vh, dur, first };
  } finally {
    v.removeAttribute('src');
    URL.revokeObjectURL(url);
  }
}
