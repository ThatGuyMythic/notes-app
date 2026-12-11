# Local test stack (builder tooling, optional)

Used to test the app end to end against a real Postgres 16 + PostgREST, with a tiny
stand-in for Supabase Auth (`fakeauth.mjs`, test only — never deploy it).
Paths assume the stack lives in `/tmp/stack`; adjust if you run it elsewhere.

1. `initdb` a cluster on port 54322 (socket dir /tmp/stack), download PostgREST v12 to /tmp/postgrest.
2. `reset.sh` loads `supabase/tests/supabase_shim.sql` + the migrations and starts PostgREST and the gateway.
3. Build the app with `VITE_SUPABASE_URL=http://localhost:54321` (kept in `.env.production.local`, which wins over the repo's `.env.production`) and the ANON_KEY printed in gateway.log,
   run `npx vite preview --port 4173`, then `python3 e2e.py` / `python3 e2e2.py` (Playwright).
