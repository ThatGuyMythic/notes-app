#!/bin/sh
set -e
pkill -f fakeauth.mjs || true
pkill -f "postgrest postgrest.conf" || true
P="psql -h /tmp/stack -p 54322 -U postgres -q -v ON_ERROR_STOP=1"
$P -c "drop schema if exists public cascade; drop schema if exists private cascade; drop schema if exists auth cascade; create schema public; grant usage on schema public to public;" 
for r in authenticator anon authenticated service_role; do $P -c "drop owned by $r" 2>/dev/null || true; $P -c "drop role if exists $r" 2>/dev/null || true; done
$P -f /home/claude/notes-app/supabase/tests/supabase_shim.sql
for f in /home/claude/notes-app/supabase/migrations/*.sql; do $P -f "$f"; done
$P -c "create role authenticator login noinherit; grant anon, authenticated, service_role to authenticator;"
cd /tmp/stack
nohup /tmp/postgrest postgrest.conf > postgrest.log 2>&1 &
nohup node fakeauth.mjs > gateway.log 2>&1 &
sleep 2
echo reset-ok
