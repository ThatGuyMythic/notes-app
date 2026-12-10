// Local check of the notify function: a due reminder becomes a notification and a
// real (encrypted, VAPID-signed) web push reaches a fake push service, which decrypts it.
import http from 'node:http';
import crypto from 'node:crypto';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
const sql = (q) => execSync(`psql -h /tmp/stack -p 54322 -U postgres -d postgres -tAc "${q.replace(/"/g, '\\"')}"`).toString().trim();
const V = JSON.parse(readFileSync('/home/claude/secrets/vapid.json', 'utf8'));

// the "browser": an ECDH key pair and auth secret
const ecdh = crypto.createECDH('prime256v1');
const uaPublic = ecdh.generateKeys();
const authSecret = crypto.randomBytes(16);
const received = [];
const server = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    received.push({ headers: req.headers, body: Buffer.concat(chunks) });
    res.writeHead(201); res.end();
  });
}).listen(9911);

// RFC 8291 aes128gcm decryption
function decrypt(body) {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  const shared = ecdh.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), uaPublic, asPublic]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, authSecret, keyInfo, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  void rs;
  return plain.subarray(0, plain.lastIndexOf(2)).toString();
}
// the VAPID header must be signed by our key
function checkVapid(h) {
  const m = /^vapid t=([^,]+),\s*k=(.+)$/.exec(h);
  if (!m) return 'bad header';
  const [hd, pl, sig] = m[1].split('.');
  const key = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: V.privateJWK.x, y: V.privateJWK.y }, format: 'jwk' });
  const ok = crypto.verify('sha256', Buffer.from(`${hd}.${pl}`), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url'));
  return { signed: ok, k: m[2] === V.publicKey, claims: JSON.parse(Buffer.from(pl, 'base64url')) };
}

const uid = '00000000-0000-4000-8000-00000000aa01';
sql(`insert into auth.users (id, email, raw_user_meta_data) values ('${uid}', 'n@x', '{"username":"notifyme"}')`);
sql(`update public.settings set prefs = '{"timezone":"America/Chicago"}' where user_id = '${uid}'`);
const main = sql(`select id from public.folders where owner_id='${uid}' and is_main`);
const ver = sql(`select v.id from public.note_versions v join public.notes n on n.id=v.note_id where n.folder_id='${main}' and n.is_central`);
// a reminder one minute ago, Chicago time
const now = new Date(Date.now() - 60_000);
const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
const g = (t) => p.find((x) => x.type === t).value;
sql(`insert into public.entries (id, version_id, author_id, body) values ('00000000-0000-4000-8000-00000000ee01', '${ver}', '${uid}', 'call ⟦n:00000000-0000-4000-8000-000000000999|mom⟧')`);
sql(`insert into public.note_dates (version_id, entry_id, start_date, start_time, reminder, created_at) values ('${ver}', '00000000-0000-4000-8000-00000000ee01', '${g('year')}-${g('month')}-${g('day')}', '${g('hour')}:${g('minute')}', true, now() - interval '1 hour')`);
sql(`insert into public.push_subscriptions (user_id, endpoint, p256dh, auth) values ('${uid}', 'https://push.test/push/abc', '${uaPublic.toString('base64url')}', '${authSecret.toString('base64url')}')`);

const call = async (headers = {}) => {
  const r = await fetch('http://localhost:8001/', { method: 'POST', headers: { 'x-cron-secret': V.cron, ...headers }, body: '{}' });
  return [r.status, await r.json()];
};
console.log('wrong secret:', (await call({ 'x-cron-secret': 'nope' }))[0]);
console.log('run 1:', JSON.stringify(await call()));
console.log('run 2 (no repeats):', JSON.stringify(await call()));
console.log('notifications:', sql(`select title || ' | ' || body || ' | ' || (pushed_at is not null) from public.notifications`));
const r = received[0];
console.log('push headers:', r && { auth: r.headers.authorization?.slice(0, 12), enc: r.headers['content-encoding'], ttl: r.headers.ttl, urgency: r.headers.urgency });
console.log('vapid:', r && JSON.stringify(checkVapid(r.headers.authorization)));
console.log('decrypted:', r && decrypt(r.body));
// a gone device is removed
server.close();
const gone = http.createServer((q, s) => { s.writeHead(410); s.end(); }).listen(9911);
sql(`update public.notifications set pushed_at = null`);
console.log('run 3 (device gone):', JSON.stringify(await call()), '| subscriptions left:', sql(`select count(*) from public.push_subscriptions`));
gone.close();
