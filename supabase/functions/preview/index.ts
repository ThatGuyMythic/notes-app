// Supabase Edge Function "preview": reads a web page's title, description and
// picture (Open Graph tags) for link previews. Results are cached for a week in
// public.link_previews so each address is fetched rarely.
//
// Only signed-in people can ask, only http(s) addresses on public hosts are fetched,
// at most 768 KB is read, and it gives up after 6 seconds.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { absolute, decode, metaContent, publicHost } from './parse.ts';

const env = (k: string) => Deno.env.get(k) ?? '';
const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const WEEK = 7 * 24 * 3600 * 1000;
const MAX_BYTES = 768 * 1024;

async function readLimited(res: Response) {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < MAX_BYTES) {
    const { done, value } = await reader.read();
    if (done || !value) break;
    chunks.push(value);
    size += value.length;
    // the tags we need are in <head>
    if (new TextDecoder().decode(value).includes('</head>')) break;
  }
  reader.cancel().catch(() => {});
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return new TextDecoder().decode(all);
}

async function fetchPreview(raw: string) {
  let url = new URL(raw);
  // follow up to 4 redirects by hand so every hop is checked
  let res: Response | null = null;
  for (let hop = 0; hop < 5; hop++) {
    if (!publicHost(url)) throw new Error('That address can’t be previewed');
    res = await fetch(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(6000),
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; KittPreview/1.0)', Accept: 'text/html,application/xhtml+xml' },
    });
    const loc = res.headers.get('location');
    if (res.status >= 300 && res.status < 400 && loc) {
      url = new URL(loc, url);
      continue;
    }
    break;
  }
  if (!res || !res.ok) throw new Error(`The page answered ${res?.status ?? 'nothing'}`);
  const type = res.headers.get('content-type') ?? '';
  if (type.startsWith('image/')) return { url: raw, final_url: url.toString(), title: url.pathname.split('/').pop() || url.hostname, description: null, image: url.toString(), site: url.hostname.replace(/^www\./, '') };
  if (!type.includes('html')) return { url: raw, final_url: url.toString(), title: null, description: null, image: null, site: url.hostname.replace(/^www\./, '') };
  const html = await readLimited(res);
  const title = metaContent(html, ['og:title', 'twitter:title']) ?? (html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ? decode(html.match(/<title[^>]*>([^<]*)<\/title>/i)![1]) : null);
  return {
    url: raw,
    final_url: url.toString(),
    title: title?.slice(0, 300) ?? null,
    description: metaContent(html, ['og:description', 'twitter:description', 'description'])?.slice(0, 500) ?? null,
    image: absolute(url, metaContent(html, ['og:image:secure_url', 'og:image', 'twitter:image', 'twitter:image:src'])),
    site: (metaContent(html, ['og:site_name']) ?? url.hostname.replace(/^www\./, '')).slice(0, 100),
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(await req.text());
  } catch {
    return json({ error: 'Bad JSON' }, 400);
  }
  const token = (typeof body.token === 'string' && body.token) || (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) return json({ error: 'Not signed in' }, 401);
  const anon = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: who, error: authError } = await anon.auth.getUser(token);
  if (authError || !who?.user) return json({ error: 'Not signed in' }, 401);

  const raw = String(body.url ?? '').trim();
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return json({ error: 'Bad address' }, 400);
  }
  if (!publicHost(u) || raw.length > 2000) return json({ error: 'That address can’t be previewed' }, 400);

  const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
  const { data: cached } = await admin.from('link_previews').select('*').eq('url', raw).maybeSingle();
  if (cached && Date.now() - Date.parse(cached.fetched_at) < WEEK) return json({ preview: cached });

  try {
    const p = await fetchPreview(raw);
    const row = { ...p, fetched_at: new Date().toISOString(), failed: false };
    await admin.from('link_previews').upsert(row);
    return json({ preview: row });
  } catch (e) {
    const row = { url: raw, final_url: raw, title: null, description: null, image: null, site: u.hostname.replace(/^www\./, ''), fetched_at: new Date().toISOString(), failed: true };
    await admin.from('link_previews').upsert(row);
    return json({ preview: row, note: e instanceof Error ? e.message : String(e) });
  }
});
