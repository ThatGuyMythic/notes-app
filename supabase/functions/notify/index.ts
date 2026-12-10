// Supabase Edge Function "notify": reminders and web push.
//
// Called every minute by pg_cron (header x-cron-secret). Each run:
//   1. finds reminders that are due and adds them to each person's notification list
//   2. pushes notifications that haven't been pushed yet (unless that type is
//      switched off, or it's someone's quiet hours: then it waits)
// Also: POST {op:"test", token} sends a test notification to the caller's devices.
//
// Settings: VAPID_KEYS ({"publicKey": JWK, "privateKey": JWK}), VAPID_SUBJECT (mailto: or https: URL), CRON_SECRET.
// Read from the function's environment, or else from Supabase Vault through notify_config()
// (secrets notify_vapid_keys / notify_vapid_subject / notify_cron_secret — see supabase/setup/notify.sql).
// Messages are encrypted with aes128gcm (RFC 8291), which every browser's push service accepts.
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY / SUPABASE_ANON_KEY are provided by Supabase.
import { createClient } from 'npm:@supabase/supabase-js@2';
import * as webpush from 'jsr:@negrel/webpush@0.5.0';
import { dueReminders, notifyPrefs, pushAllowed, type Candidate } from './_shared/reminders.ts';

const env = (k: string) => Deno.env.get(k) ?? '';
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey' },
  });

const admin = () => createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false, autoRefreshToken: false } });

interface Sub {
  id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

interface Config {
  vapidKeys: string;
  subject: string;
  cronSecret: string;
}
let config: Promise<Config> | null = null;
function getConfig() {
  config ??= (async () => {
    if (env('VAPID_KEYS') && env('CRON_SECRET')) {
      return { vapidKeys: env('VAPID_KEYS'), subject: env('VAPID_SUBJECT'), cronSecret: env('CRON_SECRET') };
    }
    const { data, error } = await admin().rpc('notify_config');
    if (error) throw error;
    const c = (data ?? {}) as Record<string, string>;
    return { vapidKeys: c.notify_vapid_keys ?? '', subject: c.notify_vapid_subject ?? '', cronSecret: c.notify_cron_secret ?? '' };
  })();
  config.catch(() => (config = null));
  return config;
}

let server: Promise<webpush.ApplicationServer> | null = null;
function appServer() {
  server ??= (async () => {
    const c = await getConfig();
    return webpush.ApplicationServer.new({
      contactInformation: c.subject || 'mailto:notes@example.invalid',
      vapidKeys: await webpush.importVapidKeys(JSON.parse(c.vapidKeys)),
    });
  })();
  return server;
}

async function sendPush(sub: Sub, payload: Record<string, unknown>): Promise<'ok' | 'gone' | 'failed'> {
  try {
    const subscriber = (await appServer()).subscribe({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } });
    await subscriber.pushTextMessage(JSON.stringify(payload), { ttl: 6 * 3600, urgency: webpush.Urgency.High });
    return 'ok';
  } catch (e) {
    if (e instanceof webpush.PushMessageError && e.isGone()) return 'gone';
    console.error('push failed', e instanceof webpush.PushMessageError ? e.toString() : e);
    return 'failed';
  }
}

async function pushTo(sb: ReturnType<typeof admin>, subs: Sub[], payload: Record<string, unknown>) {
  let delivered = 0;
  let failed = 0;
  for (const s of subs) {
    const r = await sendPush(s, payload);
    if (r === 'failed') failed++;
    if (r === 'ok') {
      delivered++;
      await sb.from('push_subscriptions').update({ last_ok_at: new Date().toISOString() }).eq('id', s.id);
    } else if (r === 'gone') {
      await sb.from('push_subscriptions').delete().eq('id', s.id);
    }
  }
  return { delivered, failed };
}

async function tick() {
  const sb = admin();
  const now = Date.now();

  // 1. due reminders -> notification list
  const { data: cands, error } = await sb.rpc('reminder_candidates');
  if (error) throw error;
  const due = dueReminders((cands ?? []) as Candidate[], now);
  let added = 0;
  if (due.length) {
    const { data, error: insErr } = await sb
      .from('notifications')
      .upsert(due, { onConflict: 'user_id,ref_key', ignoreDuplicates: true })
      .select('id');
    if (insErr) throw insErr;
    added = data?.length ?? 0;
  }

  // 2. push what hasn't been pushed (last 24 hours)
  const { data: pending, error: pErr } = await sb
    .from('notifications')
    .select('id, user_id, kind, title, body, route')
    .is('pushed_at', null)
    .gte('created_at', new Date(now - 86_400_000).toISOString())
    .order('created_at')
    .limit(200);
  if (pErr) throw pErr;
  let pushed = 0;
  if (pending?.length) {
    const users = [...new Set(pending.map((n) => n.user_id))];
    const [{ data: settings }, { data: subs }] = await Promise.all([
      sb.from('settings').select('user_id, prefs').in('user_id', users),
      sb.from('push_subscriptions').select('id, user_id, endpoint, p256dh, auth').in('user_id', users),
    ]);
    const prefsOf = new Map((settings ?? []).map((s) => [s.user_id, notifyPrefs(s.prefs)]));
    for (const n of pending) {
      const verdict = pushAllowed(prefsOf.get(n.user_id) ?? notifyPrefs(null), n.kind, now);
      if (verdict === 'later') continue;
      const mine = ((subs ?? []) as Sub[]).filter((s) => s.user_id === n.user_id);
      if (verdict === 'now' && mine.length) {
        const r = await pushTo(sb, mine, { title: n.title, body: n.body, route: n.route, id: n.id, kind: n.kind });
        pushed += r.delivered;
        // every device failed (push service trouble): try again next minute
        if (r.delivered === 0 && r.failed > 0) continue;
      }
      // switched off, no devices, or sent: either way it's done
      await sb.from('notifications').update({ pushed_at: new Date().toISOString() }).eq('id', n.id);
    }
  }
  return { due: due.length, added, pushed };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return json({ ok: true });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse((await req.text()) || '{}');
  } catch {
    return json({ error: 'Bad JSON' }, 400);
  }
  try {
    if (body.op === 'test') {
      // a signed-in person checks their own devices
      const token = typeof body.token === 'string' ? body.token : '';
      const sb = admin();
      const { data: who } = await sb.auth.getUser(token);
      if (!who?.user) return json({ error: 'Not signed in' }, 401);
      const { data: subs } = await sb.from('push_subscriptions').select('id, user_id, endpoint, p256dh, auth').eq('user_id', who.user.id);
      if (!subs?.length) return json({ error: 'No devices have notifications turned on yet.' }, 404);
      const r = await pushTo(sb, subs as Sub[], { title: 'Notes', body: 'Notifications work on this device.', route: { name: 'home' }, kind: 'system' });
      return json({ devices: subs.length, delivered: r.delivered });
    }
    const secret = (await getConfig()).cronSecret;
    if (!secret || req.headers.get('x-cron-secret') !== secret) return json({ error: 'Forbidden' }, 403);
    return json(await tick());
  } catch (e) {
    console.error(e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
