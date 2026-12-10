#!/bin/sh
pgrep -f "postgres -D /tmp/stack/pg" >/dev/null || su postgres -c "/usr/lib/postgresql/16/bin/pg_ctl -D /tmp/stack/pg -o '-p 54322 -k /tmp/stack' -l /tmp/stack/pg.log start" >/dev/null 2>&1
sleep 1
/tmp/stack/reset.sh >/dev/null 2>&1
pkill -f "vite preview" 2>/dev/null
cd /home/claude/notes-app && nohup npx vite preview --port 4173 --strictPort > /tmp/stack/preview.log 2>&1 &
sleep 3
curl -s -o /dev/null -w "preview %{http_code}\n" localhost:4173
for p in $(pgrep -f "node s3.mjs"); do kill $p; done
for p in $(pgrep -f "deno run --allow-net"); do kill $p; done
rm -rf /tmp/stack/s3data; mkdir -p /tmp/stack/s3data
cd /tmp/stack && nohup node s3.mjs > s3.log 2>&1 &
nohup /tmp/stack/fn.sh > /tmp/stack/fn.log 2>&1 &
sleep 10
tail -n 2 /tmp/stack/fn.log; tail -n 1 /tmp/stack/s3.log
