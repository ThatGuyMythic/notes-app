// Quick capture: things shared into Kitt from other apps (Android share sheet) or the
// "Quick note" shortcut land in the home chat's typing box, ready to send.
export interface Capture {
  text: string;
  files: File[];
}

let pending: Capture | null = null;
const listeners = new Set<(c: Capture) => void>();

/** The home composer takes it (now if it's open, or when it opens). */
export function deliverCapture(c: Capture) {
  if (listeners.size) listeners.forEach((l) => l(c));
  else pending = c;
}
export function onCapture(l: (c: Capture) => void) {
  if (pending) {
    const c = pending;
    pending = null;
    queueMicrotask(() => l(c));
  }
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

/** Reads what the service worker parked for a share, and clears it. */
export async function readShare(id: string): Promise<Capture | null> {
  if (!/^[a-z0-9]+$/.test(id) || typeof caches === 'undefined') return null;
  const cache = await caches.open('kitt-share');
  const metaRes = await cache.match(`/share/${id}/meta`);
  if (!metaRes) return null;
  const meta = (await metaRes.json()) as { title: string; text: string; url: string; files: { key: string; name: string; type: string }[] };
  const files: File[] = [];
  for (const f of meta.files) {
    const r = await cache.match(f.key);
    if (r) files.push(new File([await r.blob()], f.name, { type: f.type }));
    await cache.delete(f.key);
  }
  await cache.delete(`/share/${id}/meta`);
  return { text: captureText(meta.title, meta.text, meta.url), files };
}

/** Title, text and address as one message, without repeating the address. */
export function captureText(title: string, text: string, url: string) {
  const parts: string[] = [];
  const t = text.trim();
  const ti = title.trim();
  if (ti && !t.includes(ti)) parts.push(ti);
  if (t) parts.push(t);
  if (url.trim() && !t.includes(url.trim())) parts.push(url.trim());
  return parts.join('\n');
}
