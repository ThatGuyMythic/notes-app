#!/bin/sh
# Runs the notify Edge Function locally on port 8001 (needs /home/claude/secrets/vapid.json).
ANON=$(grep ANON_KEY= /tmp/stack/gateway.log | cut -d= -f2)
SERVICE=$(grep SERVICE_KEY= /tmp/stack/gateway.log | cut -d= -f2)
V=/home/claude/secrets/vapid.json
cd /home/claude/notes-app
SUPABASE_URL=http://localhost:54321 SUPABASE_ANON_KEY=$ANON SUPABASE_SERVICE_ROLE_KEY=$SERVICE \
VAPID_KEYS="$(node -e "console.log(JSON.stringify(require('$V').keys))")" VAPID_SUBJECT=https://example.invalid \
CRON_SECRET="$(node -e "console.log(require('$V').cron)")" \
  exec npx deno run --node-modules-dir=none --allow-net --allow-env --allow-read --allow-sys tools/local-stack/serve8001.ts
