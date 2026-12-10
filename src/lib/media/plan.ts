// Pure helpers for media processing (tested in tests/media.test.ts).
import type { DisplaySize } from '../../shared/types';

export const SIZE_EDGE: Record<DisplaySize, number> = { thumb: 320, medium: 1080, large: 2160 };

export interface SizePlan {
  size: DisplaySize;
  w: number;
  h: number;
}

/** Which display copies to make for an image of width x height. Never upscales. */
export function planSizes(width: number, height: number, isVideo = false): SizePlan[] {
  const long = Math.max(width, height);
  const fit = (edge: number) => {
    const scale = Math.min(1, edge / long);
    return { w: Math.max(1, Math.round(width * scale)), h: Math.max(1, Math.round(height * scale)) };
  };
  const out: SizePlan[] = [{ size: 'thumb', ...fit(SIZE_EDGE.thumb) }];
  if (long > SIZE_EDGE.thumb * 1.25) out.push({ size: 'medium', ...fit(SIZE_EDGE.medium) });
  // video posters stop at medium; large only when it adds real detail
  if (!isVideo && long > SIZE_EDGE.medium * 1.25) out.push({ size: 'large', ...fit(SIZE_EDGE.large) });
  return out;
}

export const QUALITY = {
  standard: { webp: 78, avif: 50 },
  high: { webp: 90, avif: 66 },
} as const;

/** Screenshots (PNG, or named like one) keep exact pixels: lossless WebP only. */
export function looksLikeScreenshot(name: string, mime: string) {
  return mime === 'image/png' || /screen ?shot|screenshot|scrn/i.test(name);
}

const EXT: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/heic': 'heic',
  'image/heif': 'heif', 'image/avif': 'avif', 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm',
};

/** Safe stored name for an original, e.g. "original.jpg". */
export function originalName(fileName: string, mime: string) {
  const fromName = /\.([a-z0-9]{1,5})$/i.exec(fileName)?.[1]?.toLowerCase();
  const ext = EXT[mime] ?? fromName ?? 'bin';
  return `original.${ext.replace(/[^a-z0-9]/g, '') || 'bin'}`;
}

export function mediaType(mime: string, fileName = ''): 'image' | 'video' | null {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (/\.(heic|heif|jpe?g|png|webp|gif|avif)$/i.test(fileName)) return 'image';
  if (/\.(mp4|mov|webm|m4v)$/i.test(fileName)) return 'video';
  return null;
}

export function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${units[i]}`;
}

export function formatDuration(ms: number) {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
