// The Kitt Worker: serves the app's files (from dist/) and, once a day, pings the
// database so the free Supabase project isn't paused for being quiet.
// The address and key below are the public ones the app itself uses (not secrets).
const SUPABASE_URL = 'https://hqrxuvwetcpoofhlnrgv.supabase.co';
const PUBLIC_KEY = 'sb_publishable_N-qZArt-6aT-QzsvKE30Mw_zpFj_K1R';

async function keepAlive() {
  const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/keep_alive`, {
    method: 'POST',
    headers: { apikey: PUBLIC_KEY, 'Content-Type': 'application/json' },
    body: '{}',
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`keep_alive failed: ${r.status} ${text}`);
  return text;
}

export default {
  // app files; unknown paths get index.html (set in wrangler.jsonc)
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.hostname === 'www.kittnotes.app') {
      url.hostname = 'kittnotes.app';
      return Response.redirect(url.toString(), 301);
    }
    return env.ASSETS.fetch(request);
  },
  async scheduled(_event, _env, ctx) {
    ctx.waitUntil(keepAlive());
  },
};
