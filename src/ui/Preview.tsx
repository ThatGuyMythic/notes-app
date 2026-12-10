// A link preview card: picture, title, description and site, from the page itself.
import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect } from 'react';
import { db } from '../lib/db';
import { fetchPreview } from '../services/previews';

const WEEK = 7 * 24 * 3600 * 1000;
const asking = new Set<string>();

/** The first web address in a piece of text, if any. */
export function firstUrl(text: string): string | null {
  const m = text.match(/\bhttps?:\/\/[^\s<>"'⟦⟧]+/i);
  if (!m) return null;
  return m[0].replace(/[),.;:!?]+$/, '');
}

export function usePreview(url: string | null) {
  // null = not on this device yet; undefined = still looking
  const p = useLiveQuery(async () => (url ? ((await db.link_previews.get(url)) ?? null) : null), [url]);
  useEffect(() => {
    if (!url || p === undefined) return;
    if (p && Date.now() - Date.parse(p.fetched_at) < WEEK) return;
    if (asking.has(url) || (typeof navigator !== 'undefined' && !navigator.onLine)) return;
    asking.add(url);
    void fetchPreview(url)
      .then((r) => r && db.link_previews.put(r))
      .finally(() => asking.delete(url));
  }, [url, p]);
  return p && !p.failed && (p.title || p.description || p.image) ? p : null;
}

/** Text with its web addresses tappable. */
export function Linkified({ text }: { text: string }) {
  const parts = text.split(/(\bhttps?:\/\/[^\s<>"']+)/i);
  if (parts.length === 1) return <>{text}</>;
  return (
    <>
      {parts.map((part, i) => {
        if (i % 2 === 0) return part;
        const trail = part.match(/[),.;:!?]+$/)?.[0] ?? '';
        const href = trail ? part.slice(0, -trail.length) : part;
        return (
          <span key={i}>
            <a className="inline-url" href={href} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>{href}</a>
            {trail}
          </span>
        );
      })}
    </>
  );
}

export function PreviewCard({ url, onOpen }: { url: string; onOpen?: () => void }) {
  const p = usePreview(url);
  if (!p) return null;
  return (
    <a
      className="preview-card"
      href={url}
      target="_blank"
      rel="noopener noreferrer"
      onClick={(e) => {
        e.stopPropagation();
        if (onOpen) {
          e.preventDefault();
          onOpen();
        }
      }}
    >
      {p.image && <img className="preview-img" src={p.image} alt="" loading="lazy" referrerPolicy="no-referrer" onError={(e) => ((e.target as HTMLImageElement).style.display = 'none')} />}
      <span className="preview-text">
        {p.title && <span className="preview-title">{p.title}</span>}
        {p.description && <span className="preview-desc">{p.description}</span>}
        {p.site && <span className="preview-site">{p.site}</span>}
      </span>
    </a>
  );
}
