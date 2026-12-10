// Daily keep-alive for the notes app's Supabase project (free plan pauses
// after a quiet week). Runs on a Cloudflare Cron Trigger; calls the
// keep_alive() database function with the public (anon) key — no secrets.
// Set two plain-text variables on this Worker: SUPABASE_URL, SUPABASE_ANON_KEY.
async function ping(env) {
  const url = `${env.SUPABASE_URL.trim().replace(/\/+$/, '')}/rest/v1/rpc/keep_alive`;
  const key = env.SUPABASE_ANON_KEY.trim();
  const r = await fetch(url, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: '{}',
  });
  const text = await r.text();
  if (!r.ok) throw new Error(`keep_alive failed: ${r.status} ${text}`);
  return text;
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(ping(env));
  },
  // Opening the Worker's URL runs it once, so you can check it works.
  async fetch(_req, env) {
    try {
      return new Response(`ok ${await ping(env)}`);
    } catch (e) {
      return new Response(String(e), { status: 500 });
    }
  },
};
