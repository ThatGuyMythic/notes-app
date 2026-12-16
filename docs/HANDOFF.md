# Kitt — handoff guide for a reviewer or developer

Kitt is a chat-style notes app (an installable web app, or PWA) for its owner and a small
group of friends. You type into a chat, and messages land in folders and notes. Folders
can be shared with friends. It works offline and syncs when it's back online.

- Live: https://kittnotes.app (the old address, notes-app.srlourobertson2317.workers.dev,
  now only shows a "Kitt has moved" page after uploading anything left on that device)
- Owner: the GitHub account that owns this repository
- Security review scope and known issues: [SECURITY-REVIEW.md](SECURITY-REVIEW.md)
- Status: complete (Dec 16, 2026). Last full check: 234 unit/database tests, every browser
  check in `tools/local-stack/` at phone and desktop size, and the live site at both sizes.

## The pieces

| Piece | What it does | Where |
|---|---|---|
| Web app | React 19 + TypeScript + Vite, offline-first (Dexie / IndexedDB), service worker via vite-plugin-pwa | `src/` |
| Hosting | Cloudflare Worker serving the built files, deployed automatically from `main` by Cloudflare's Git integration. A small cron pings the database twice a day so the free Supabase project isn't paused | `wrangler.jsonc`, `worker/index.js` |
| Database + sign-in | Supabase (Postgres, Auth, Realtime). All access rules are row-level security in the migrations | `supabase/migrations/` |
| Server functions | Supabase Edge Functions (Deno): `media` (short-lived upload/view links for photos and videos), `notify` (reminders and web push, run every minute by pg_cron), `preview` (link previews) | `supabase/functions/` |
| Photo/video storage | Cloudflare R2 bucket `notes-media`, reached only through the `media` function | — |
| Email | Supabase Auth sends sign-up and password emails through Resend (SMTP, `kitt@kittnotes.app`) | Supabase dashboard |
| Domain | kittnotes.app, registered at Cloudflare | Cloudflare dashboard |

The app talks to Supabase only through `src/services/backend.ts`, and storage only
through the `media` function. These two small layers are where you'd swap providers.

## Source map

```
src/shared/      the message parser, naming rules, dates and reminders (pure TS, also used by the notify function)
src/lib/         local database, sync engine (outbox → apply_batch RPC, sync_pull RPC), media pipeline, search, undo
src/services/    backend.ts (Supabase), push.ts
src/ui/          screens and components
supabase/        migrations (run in order), edge functions, setup/notify.sql (Vault + cron setup)
tests/           unit tests; tests/db/ run against a real Postgres (row-level security, sharing, names)
tools/local-stack/  scripts that run the whole app against a local Postgres + PostgREST and drive it with Playwright
```

## Running it

```
npm ci
npm test          # 197 tests; tests/db needs a local Postgres 16 (see tools/local-stack/README.md)
npm run build     # type-check + production build into dist/
npm run dev       # needs .env.local with VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY
```

The production build reads the project's public address and publishable key from
`.env.production`. These are public values; every visitor's browser sees them.
For the local test stack, `.env.production.local` (not in git) points the build at `localhost` instead.

End-to-end checks: `tools/local-stack/up.sh` starts Postgres, PostgREST, a stand-in for
Supabase Auth and the preview server. Then run any `tools/local-stack/*.py` script (most
take `phone` or `desktop`). These scripts are builder tooling and are never deployed.

## Deploying

- **App:** push to `main`. Cloudflare builds (`npm run build`) and deploys in 1–3 minutes.
- **Database:** apply new files in `supabase/migrations/` in order (Supabase SQL editor, CLI or MCP).
  Every file has been applied to production up to `20261211000015_name_rules.sql`.
- **Edge functions:** `supabase functions deploy <name>`. `notify` and `preview` run
  with `verify_jwt = false` and check callers themselves: `notify` uses a cron secret,
  and `preview` checks the user's token.

## Secrets: where they live (never in this repo)

| Secret | Lives in |
|---|---|
| Supabase service role key | Supabase only (functions receive it automatically). Never in the app |
| R2 access keys | Supabase → Edge Functions → Secrets (`R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`) |
| VAPID private key, cron secret | Supabase Vault (`notify_vapid_keys`, `notify_cron_secret`), read through `notify_config()` |
| Resend API key | Supabase → Authentication → SMTP settings |
| Database password | The owner's password manager |

The git history was scanned on Dec 11, 2026: none of these values appear in any commit.
The only key in the repo is the web-push *public* key, which is public by design.

**Giving a reviewer access safely:** add them to the GitHub repository with read access.
If they need the live systems, invite them to the Supabase organization with the lowest
role that does the job, and remove them when they're done. Don't send secrets by chat
or email. Ideally they test against a Supabase branch or the local stack, not production.

## Accounts the owner holds

GitHub (code) · Cloudflare (hosting, R2, domain) · Supabase (database, auth, functions)
· Resend (email).
