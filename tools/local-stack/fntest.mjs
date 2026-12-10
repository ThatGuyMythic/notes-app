// End-to-end check of the media function against the local stack + fake S3.
const BASE = 'http://localhost:54321';
const ANON = (await import('node:fs')).readFileSync('/tmp/stack/gateway.log', 'utf8').match(/ANON_KEY=(\S+)/)[1];
const j = async (path, body, token = ANON, method = 'POST') => {
  const r = await fetch(BASE + path, { method, headers: { apikey: ANON, Authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
  const t = await r.text(); let d; try { d = JSON.parse(t); } catch { d = t; } return { status: r.status, d };
};
const signup = async (u) => (await j('/auth/v1/signup', { email: `${u}@x.com`, password: 'password123', data: { username: u } })).d;
const A = await signup('fna'), B = await signup('fnb');
const rows = (t, q, tok) => j(`/rest/v1/${t}?${q}`, undefined, tok, 'GET');
const mainA = (await rows('folders', 'select=id&is_main=eq.true', A.access_token)).d[0].id;
const ver = (await rows('note_versions', 'select=id,notes!inner(folder_id,is_central)&notes.folder_id=eq.' + mainA, A.access_token)).d[0].id;
const entry = crypto.randomUUID(), media = crypto.randomUUID(), ts = new Date().toISOString();
let r = await j('/rest/v1/rpc/apply_batch', { ops: [
  { t: 'entries', op: 'insert', row: { id: entry, version_id: ver, author_id: A.user.id, type: 'media', body: 'cap', created_at: ts } },
  { t: 'media', op: 'insert', row: { id: media, entry_id: entry, uploader_id: A.user.id, type: 'image', mime: 'image/png', original_name: 'original.png', size_bytes: 4,
    display: { thumb: { w: 1, h: 1, files: { webp: { name: 'thumb.webp', bytes: 3 } } } }, created_at: ts } },
] }, A.access_token);
console.log('insert', r.status);
const fn = (body, tok) => j('/functions/v1/media', body, tok);
r = await fn({ op: 'sign-upload', mediaId: media, names: ['original.png', 'thumb.webp'] }, A.access_token);
console.log('sign-upload A', r.status, Object.keys(r.d.urls ?? {}));
for (const [name, url] of Object.entries(r.d.urls)) {
  const put = await fetch(url, { method: 'PUT', body: name === 'original.png' ? 'ORIG' : 'TMB', headers: { 'content-type': 'application/octet-stream' } });
  console.log('PUT', name, put.status);
}
console.log('sign-upload by B (not uploader)', (await fn({ op: 'sign-upload', mediaId: media, names: ['x.webp'] }, B.access_token)).status);
console.log('sign-upload bad name', (await fn({ op: 'sign-upload', mediaId: media, names: ['../x'] }, A.access_token)).status);
r = await fn({ op: 'sign-read', mediaIds: [media] }, A.access_token);
const got = await fetch(r.d.urls[media]['thumb.webp']); console.log('read thumb', got.status, await got.text());
r = await fn({ op: 'sign-read', mediaIds: [media], original: true }, A.access_token);
console.log('read original', await (await fetch(r.d.urls[media]['original.png'])).text());
r = await fn({ op: 'sign-read', mediaIds: [media] }, B.access_token); console.log('B read urls', JSON.stringify(r.d.urls));
console.log('no token', (await fn({ op: 'sign-read', mediaIds: [media] })).status);
const tampered = (await fn({ op: 'sign-read', mediaIds: [media] }, A.access_token)).d.urls[media]['thumb.webp'].replace(`/${media}/`, `/${crypto.randomUUID()}/`);
console.log('tampered link', (await fetch(tampered)).status);
await j('/rest/v1/rpc/apply_batch', { ops: [{ t: 'entries', op: 'delete', id: entry }] }, A.access_token);
r = await fn({ op: 'gc' }, A.access_token); console.log('gc', JSON.stringify(r.d));
const after = await fetch('http://localhost:4569/notes-media/' + `u/${A.user.id}/${media}/original.png`);
console.log('object after gc (expect 403/404)', after.status);
