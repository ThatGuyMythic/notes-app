/// <reference lib="webworker" />
// Makes display copies off the main thread: resize, then encode AVIF + WebP
// (or lossless WebP for screenshots) and a tiny blurred placeholder.
import encodeAvif from '@jsquash/avif/encode';
import encodeWebp from '@jsquash/webp/encode';
import type { SizePlan } from './plan';

export interface WorkRequest {
  id: number;
  source: Blob | ImageBitmap;
  mime: string;
  sizes: SizePlan[] | null; // null: plan from the decoded size
  isVideo: boolean;
  lossless: boolean;
  quality: { webp: number; avif: number };
}

export interface WorkResult {
  id: number;
  width: number;
  height: number;
  copies: { size: SizePlan['size']; w: number; h: number; webp: ArrayBuffer; avif?: ArrayBuffer }[];
  placeholder: string;
  error?: string;
}

function draw(bitmap: ImageBitmap | OffscreenCanvas, w: number, h: number): OffscreenCanvas {
  // halve step by step for big reductions: keeps downscaled images sharp
  let src: ImageBitmap | OffscreenCanvas = bitmap;
  let sw = bitmap.width;
  let sh = bitmap.height;
  while (sw / 2 >= w && sh / 2 >= h) {
    sw = Math.round(sw / 2);
    sh = Math.round(sh / 2);
    const step = new OffscreenCanvas(sw, sh);
    const c = step.getContext('2d')!;
    c.imageSmoothingQuality = 'high';
    c.drawImage(src, 0, 0, sw, sh);
    src = step;
  }
  const out = new OffscreenCanvas(w, h);
  const ctx = out.getContext('2d')!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, w, h);
  return out;
}

const pixels = (c: OffscreenCanvas) => c.getContext('2d')!.getImageData(0, 0, c.width, c.height);

function toBase64(buf: ArrayBuffer) {
  let s = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return btoa(s);
}

const isHeic = (mime: string) => /image\/hei[cf]/i.test(mime);

/** HEIC/HEIF (common on phones) that the browser can't open itself: decode with libheif (loaded only when needed). */
async function decodeHeic(blob: Blob): Promise<ImageBitmap> {
  const { default: factory } = await import('libheif-js/libheif-wasm/libheif-bundle.mjs');
  const libheif = factory();
  const decoder = new libheif.HeifDecoder();
  const images = decoder.decode(new Uint8Array(await blob.arrayBuffer()));
  if (!images?.length) throw new Error('UNDECODABLE: not a readable HEIC image');
  const image = images[0];
  const width = image.get_width();
  const height = image.get_height();
  const data = await new Promise<ImageData>((resolve, reject) => {
    image.display({ data: new Uint8ClampedArray(width * height * 4), width, height }, (out: ImageData | null) =>
      out ? resolve(new ImageData(new Uint8ClampedArray(out.data), width, height)) : reject(new Error('UNDECODABLE: HEIC decode failed')),
    );
  });
  images.forEach((i: { free?: () => void }) => i.free?.());
  return createImageBitmap(data);
}

async function decode(source: Blob | ImageBitmap, mime: string): Promise<ImageBitmap> {
  if (!(source instanceof Blob)) return source;
  try {
    return await createImageBitmap(source, { imageOrientation: 'from-image' });
  } catch (e) {
    if (isHeic(mime) || isHeic(source.type)) return decodeHeic(source);
    // some phones label HEIC files oddly: sniff the "ftyp" box
    const head = new Uint8Array(await source.slice(4, 12).arrayBuffer());
    const brand = String.fromCharCode(...head);
    if (/^ftyp(heic|heix|hevc|mif1|msf1)/.test(brand)) return decodeHeic(source);
    throw new Error(`UNDECODABLE: ${e instanceof Error ? e.message : 'this image format cannot be read here'}`);
  }
}

async function work(req: WorkRequest): Promise<WorkResult> {
  const bitmap = await decode(req.source, req.mime);
  const { planSizes } = await import('./plan');
  const sizes = req.sizes ?? planSizes(bitmap.width, bitmap.height, req.isVideo);
  const copies: WorkResult['copies'] = [];
  for (const s of sizes) {
    const data = pixels(draw(bitmap, s.w, s.h));
    const webp = await encodeWebp(data, req.lossless ? { lossless: 1, quality: 100 } : { quality: req.quality.webp });
    let avif: ArrayBuffer | undefined;
    if (!req.lossless) {
      try {
        avif = await encodeAvif(data, { quality: req.quality.avif, speed: 8 });
      } catch {
        avif = undefined; // WebP still works everywhere
      }
    }
    copies.push({ size: s.size, w: s.w, h: s.h, webp, avif });
  }
  const long = Math.max(bitmap.width, bitmap.height);
  const tiny = draw(bitmap, Math.max(1, Math.round((bitmap.width / long) * 24)), Math.max(1, Math.round((bitmap.height / long) * 24)));
  const ph = await encodeWebp(pixels(tiny), { quality: 40 });
  const result: WorkResult = {
    id: req.id,
    width: bitmap.width,
    height: bitmap.height,
    copies,
    placeholder: `data:image/webp;base64,${toBase64(ph)}`,
  };
  bitmap.close();
  return result;
}

self.onmessage = async (e: MessageEvent<WorkRequest>) => {
  try {
    const r = await work(e.data);
    const transfer = r.copies.flatMap((c) => (c.avif ? [c.webp, c.avif] : [c.webp]));
    (self as unknown as Worker).postMessage(r, transfer);
  } catch (err) {
    (self as unknown as Worker).postMessage({ id: e.data.id, error: err instanceof Error ? err.message : String(err) });
  }
};
