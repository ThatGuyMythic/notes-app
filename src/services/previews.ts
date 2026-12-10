// Link previews (title, description, picture) from the "preview" server function,
// kept on this device so they show offline. Swap this file to change providers.
import { backend } from './backend';

export interface LinkPreview {
  url: string;
  final_url: string | null;
  title: string | null;
  description: string | null;
  image: string | null;
  site: string | null;
  failed: boolean;
  fetched_at: string;
}

export async function fetchPreview(url: string): Promise<LinkPreview | null> {
  const token = await backend.accessToken();
  if (!token) return null;
  try {
    // a "simple" request (no preflight); the token travels in the body
    const res = await fetch(`${backend.functionsUrl}/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ url, token }),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { preview?: LinkPreview };
    return data.preview ?? null;
  } catch {
    return null;
  }
}
