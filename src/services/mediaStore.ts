// Talks to the "media" server function, which signs short-lived links for the
// storage bucket (Cloudflare R2). Swap this file to change providers.
import { backend, BackendError } from './backend';

export interface MediaStore {
  /** Links to upload files of one of my media items: name -> PUT url. */
  uploadUrls(mediaId: string, names: string[]): Promise<Record<string, string>>;
  /** Links to view display copies (or originals) of media I can see: id -> name -> GET url. */
  readUrls(mediaIds: string[], original?: boolean): Promise<Record<string, Record<string, string>>>;
  /** Copy the stored files of one media item to another (a copied version). */
  copy(fromId: string, toId: string): Promise<void>;
  /** Delete files of my deleted media. Returns true if there may be more. */
  collectGarbage(): Promise<boolean>;
}

async function call<T>(body: unknown): Promise<T> {
  const token = await backend.accessToken();
  if (!token) throw new BackendError('Not signed in', 'auth');
  let res: Response;
  try {
    // A "simple" request (text/plain body, no custom headers) skips the CORS
    // preflight, which some VPNs and filters block. The token travels in the body.
    res = await fetch(`${backend.functionsUrl}/media`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ ...(body as object), token }),
    });
  } catch (e) {
    throw new BackendError(`Couldn't reach the upload service (${String(e)})`, 'network');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const kind = res.status >= 500 || res.status === 429 ? 'network' : res.status === 401 ? 'auth' : 'rejected';
    throw new BackendError((data as { error?: string }).error ?? `Media server error ${res.status}`, kind);
  }
  return data as T;
}

export const mediaStore: MediaStore = {
  async uploadUrls(mediaId, names) {
    return (await call<{ urls: Record<string, string> }>({ op: 'sign-upload', mediaId, names })).urls;
  },
  async readUrls(mediaIds, original = false) {
    if (mediaIds.length === 0) return {};
    return (await call<{ urls: Record<string, Record<string, string>> }>({ op: 'sign-read', mediaIds, original })).urls;
  },
  async copy(fromId, toId) {
    await call({ op: 'copy', fromId, toId });
  },
  async collectGarbage() {
    return (await call<{ more: boolean }>({ op: 'gc' })).more;
  },
};
