#!/bin/sh
ANON=$(grep ANON_KEY= /tmp/stack/gateway.log | cut -d= -f2)
cd /home/claude/notes-app
SUPABASE_URL=http://localhost:54321 SUPABASE_ANON_KEY=$ANON R2_BUCKET=notes-media R2_ACCESS_KEY_ID=S3RVER R2_SECRET_ACCESS_KEY=S3RVER S3_ENDPOINT=http://localhost:4569 S3_REGION=us-east-1 \
  exec npx deno run --node-modules-dir=none --allow-net --allow-env --allow-read --allow-sys supabase/functions/media/index.ts
