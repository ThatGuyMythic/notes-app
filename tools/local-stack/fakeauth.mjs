// Local stand-in for Supabase's /auth/v1 and /rest/v1 gateway, for testing only.
import http from 'node:http';
import crypto from 'node:crypto';
import pg from 'pg';
const SECRET = 'super-secret-jwt-token-with-at-least-32-characters-long';
const pool = new pg.Pool({ host: '/tmp/stack', port: 54322, user: 'postgres', database: 'postgres' });
const b64 = (o) => Buffer.from(typeof o === 'string' ? o : JSON.stringify(o)).toString('base64url');
const sign = (claims) => { const h = b64({ alg: 'HS256', typ: 'JWT' }), p = b64(claims); return `${h}.${p}.${crypto.createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url')}`; };
const users = new Map(); // email -> {id,password,meta}
const refresh = new Map();
export const ANON = sign({ role: 'anon', iss: 'local', exp: 2000000000 });
console.log('ANON_KEY=' + ANON);
console.log('SERVICE_KEY=' + sign({ role: 'service_role', iss: 'local', exp: 2000000000 }));
function session(u) {
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const user = { id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, user_metadata: u.meta, app_metadata: { provider: 'email' }, created_at: new Date().toISOString() };
  const rt = crypto.randomUUID(); refresh.set(rt, u.email);
  return { access_token: sign({ sub: u.id, role: 'authenticated', aud: 'authenticated', email: u.email, exp }), token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: rt, user };
}
const body = (req) => new Promise((r) => { let d = ''; req.on('data', (c) => (d += c)); req.on('end', () => r(d ? JSON.parse(d) : {})); });
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
const send = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json', ...cors }); res.end(obj === undefined ? '' : JSON.stringify(obj)); };
http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); return res.end(); }
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/functions/v1/media') || url.pathname.startsWith('/functions/v1/notify')) {
    const headers = { ...req.headers }; delete headers.host;
    const up = http.request({ host: 'localhost', port: url.pathname.includes('notify') ? 8001 : 8000, path: '/', method: req.method, headers }, (r) => { res.writeHead(r.statusCode, { ...r.headers, ...cors }); r.pipe(res); });
    up.on('error', (e) => send(res, 502, { message: String(e) }));
    return req.pipe(up);
  }
  if (url.pathname.startsWith('/rest/v1')) {
    const headers = { ...req.headers }; delete headers.host;
    const up = http.request({ host: 'localhost', port: 3000, path: req.url.replace('/rest/v1', '') || '/', method: req.method, headers }, (r) => { res.writeHead(r.statusCode, { ...r.headers, ...cors }); r.pipe(res); });
    up.on('error', (e) => send(res, 502, { message: String(e) }));
    return req.pipe(up);
  }
  try {
    if (url.pathname === '/auth/v1/signup') {
      const b = await body(req);
      if (users.has(b.email)) return send(res, 422, { code: 422, msg: 'User already registered', error_code: 'user_already_exists' });
      // (tests can pick the id: an email starting id-<uuid> signs up as that user)
      const fixed = /^id-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/.exec(b.email ?? '');
      const u = { id: fixed ? fixed[1] : crypto.randomUUID(), email: b.email, password: b.password, meta: b.data ?? {} };
      try { await pool.query('insert into auth.users (id, email, raw_user_meta_data) values ($1,$2,$3)', [u.id, u.email, u.meta]); }
      catch (e) { console.log('signup error', e.message); return send(res, 500, { code: 500, msg: 'Database error saving new user', error_code: 'unexpected_failure' }); }
      users.set(b.email, u);
      return send(res, 200, session(u));
    }
    if (url.pathname === '/auth/v1/token') {
      const b = await body(req);
      if (url.searchParams.get('grant_type') === 'password') {
        const u = users.get(b.email);
        if (!u || u.password !== b.password) return send(res, 400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
        return send(res, 200, session(u));
      }
      const email = refresh.get(b.refresh_token);
      if (!email) return send(res, 400, { code: 400, error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' });
      return send(res, 200, session(users.get(email)));
    }
    if (url.pathname === '/auth/v1/user') {
      const tok = (req.headers.authorization ?? '').replace('Bearer ', '');
      const claims = JSON.parse(Buffer.from(tok.split('.')[1] ?? '', 'base64url').toString() || '{}');
      const u = [...users.values()].find((x) => x.id === claims.sub);
      return u ? send(res, 200, session(u).user) : send(res, 401, { msg: 'no user' });
    }
    if (url.pathname === '/auth/v1/logout') return send(res, 204);
    send(res, 404, { msg: 'not found ' + url.pathname });
  } catch (e) { send(res, 500, { msg: String(e) }); }
}).listen(54321, () => console.log('gateway on 54321'));
