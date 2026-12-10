// Supabase Edge Function "media": hands out short-lived links for uploading
// and viewing files, and deletes files whose rows are gone.
//
// Files live in any S3-compatible bucket (Cloudflare R2 by default) under
//   u/<uploader_id>/<media_id>/<name>
// Access is checked by reading the media row with the caller's own token, so
// the database's row-level security decides who may see what.
//
// Secrets (Supabase dashboard -> Edge Functions -> Secrets):
//   R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET
//   optional S3_ENDPOINT to use another S3-compatible provider.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { AwsClient } from 'npm:aws4fetch@1.0.20';

const env = (k: string) => Deno.env.get(k) ?? '';
const BUCKET = env('R2_BUCKET');
const ENDPOINT = env('S3_ENDPOINT') || `https://${env('R2_ACCOUNT_ID')}.r2.cloudflarestorage.com`;
const s3 = new AwsClient({
  accessKeyId: env('R2_ACCESS_KEY_ID'),
  secretAccessKey: env('R2_SECRET_ACCESS_KEY'),
  service: 's3',
  region: env('S3_REGION') || 'auto',
});

const UPLOAD_TTL = 60 * 60; // 1 hour
const READ_TTL = 6 * 60 * 60; // 6 hours
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

const keyOf = (uploader: string, mediaId: string, name: string) => `u/${uploader}/${mediaId}/${name}`;
const objectUrl = (key: string) => `${ENDPOINT}/${BUCKET}/${key.split('/').map(encodeURIComponent).join('/')}`;

async function presign(method: 'GET' | 'PUT', key: string, ttl: number) {
  const url = new URL(objectUrl(key));
  url.searchParams.set('X-Amz-Expires', String(ttl));
  const signed = await s3.sign(new Request(url, { method }), { aws: { signQuery: true } });
  return signed.url;
}

interface MediaRow {
  id: string;
  uploader_id: string;
  original_name: string;
  display: Record<string, { files?: Record<string, { name: string }> }>;
}

const displayNames = (row: MediaRow) =>
  Object.entries(row.display ?? {})
    .filter(([k]) => k !== 'rev')
    .flatMap(([, v]) => Object.values(v?.files ?? {}).map((f) => f.name));

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  if (!BUCKET || !env('R2_ACCESS_KEY_ID')) return json({ error: 'Storage is not set up yet (missing R2 secrets).' }, 503);

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(await req.text());
  } catch {
    return json({ error: 'Bad JSON' }, 400);
  }
  // The app sends the token in the body (a "simple" request with no CORS
  // preflight, which some VPNs block); an Authorization header also works.
  const token = (typeof body.token === 'string' && body.token) || (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  if (!token) return json({ error: 'Not signed in' }, 401);
  const sb = createClient(env('SUPABASE_URL'), env('SUPABASE_ANON_KEY'), {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: who, error: authError } = await sb.auth.getUser(token);
  if (authError || !who?.user) return json({ error: 'Not signed in' }, 401);
  const userId = who.user.id;

  try {
    switch (body.op) {
      // Links to upload this user's own files for one media row.
      case 'sign-upload': {
        const mediaId = String(body.mediaId ?? '');
        const names = Array.isArray(body.names) ? body.names.map(String) : [];
        if (!UUID.test(mediaId) || names.length === 0 || names.length > 16 || !names.every((n) => NAME.test(n))) {
          return json({ error: 'Bad request' }, 400);
        }
        const { data, error } = await sb.from('media').select('id, uploader_id').eq('id', mediaId).maybeSingle();
        if (error) throw error;
        if (!data) return json({ error: 'Not found' }, 404);
        if (data.uploader_id !== userId) return json({ error: 'Only the uploader can upload files' }, 403);
        const urls: Record<string, string> = {};
        for (const n of names) urls[n] = await presign('PUT', keyOf(userId, mediaId, n), UPLOAD_TTL);
        return json({ urls, expiresIn: UPLOAD_TTL });
      }

      // Links to view files of media rows this user can see.
      case 'sign-read': {
        const ids = (Array.isArray(body.mediaIds) ? body.mediaIds : []).map(String).filter((x) => UUID.test(x)).slice(0, 200);
        const original = body.original === true;
        if (ids.length === 0) return json({ urls: {} });
        const { data, error } = await sb.from('media').select('id, uploader_id, original_name, display').in('id', ids);
        if (error) throw error;
        const urls: Record<string, Record<string, string>> = {};
        for (const row of (data ?? []) as MediaRow[]) {
          const names = original ? [row.original_name] : displayNames(row);
          urls[row.id] = {};
          for (const n of names) {
            if (NAME.test(n)) urls[row.id][n] = await presign('GET', keyOf(row.uploader_id, row.id, n), READ_TTL);
          }
        }
        return json({ urls, expiresIn: READ_TTL });
      }

      // Copy the files of a media row into another row (a copied note version, or
      // the copy someone keeps when they leave a shared folder). The caller must
      // own the new row and see the source (or the row must be a copy of it); the
      // copies count against the caller's storage.
      case 'copy': {
        const fromId = String(body.fromId ?? '');
        const toId = String(body.toId ?? '');
        if (!UUID.test(fromId) || !UUID.test(toId) || fromId === toId) return json({ error: 'Bad request' }, 400);
        const { data, error } = await sb.from('media').select('id, uploader_id, original_name, display').in('id', [fromId, toId]);
        if (error) throw error;
        let src = (data ?? []).find((r) => r.id === fromId) as MediaRow | undefined;
        const dst = (data ?? []).find((r) => r.id === toId) as MediaRow | undefined;
        if (!src && dst) {
          // a copy kept after leaving a shared folder: the database vouches for its source
          const { data: s, error: e2 } = await sb.rpc('media_copy_source', { p_copy: toId });
          if (e2) throw e2;
          src = ((s ?? []) as MediaRow[]).find((r) => r.id === fromId);
        }
        if (!src || !dst) return json({ error: 'Not found' }, 404);
        if (dst.uploader_id !== userId) return json({ error: 'Only your own copies can be filled' }, 403);
        const names = [...new Set([src.original_name, ...displayNames(src)])].filter((n) => NAME.test(n));
        for (const n of names) {
          const res = await s3.fetch(objectUrl(keyOf(userId, toId, n)), {
            method: 'PUT',
            headers: { 'x-amz-copy-source': `/${BUCKET}/${keyOf(src.uploader_id, fromId, n).split('/').map(encodeURIComponent).join('/')}` },
          });
          if (!res.ok) {
            // a display copy that was never made is fine; the original is not
            if (res.status === 404 && n !== src.original_name) continue;
            return json({ error: `Copy failed for ${n} (${res.status})` }, res.status === 404 ? 404 : 502);
          }
        }
        return json({ copied: names.length });
      }

      // Remove files of this user's deleted media.
      case 'gc': {
        const { data, error } = await sb.rpc('my_media_garbage', { max_rows: 50 });
        if (error) throw error;
        const done: number[] = [];
        for (const g of (data ?? []) as { id: number; media_id: string; names: string[] }[]) {
          let ok = true;
          for (const n of g.names ?? []) {
            if (!NAME.test(n)) continue;
            const res = await s3.fetch(objectUrl(keyOf(userId, g.media_id, n)), { method: 'DELETE' });
            if (!res.ok && res.status !== 404) ok = false;
          }
          if (ok) done.push(g.id);
        }
        if (done.length) {
          const { error: clearError } = await sb.rpc('clear_media_garbage', { ids: done });
          if (clearError) throw clearError;
        }
        return json({ removed: done.length, more: (data ?? []).length === 50 });
      }

      default:
        return json({ error: 'Unknown op' }, 400);
    }
  } catch (e) {
    console.error(e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
