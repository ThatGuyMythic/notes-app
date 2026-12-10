# Kitt — chat-style personal notes app

Stages 1–8 of 10: accounts, row-level security, nested folders, notes, central notes,
bubbles, checklists, the home chat and composer, hold menus, side flip,
offline-first storage with a sync queue, offline search, basic theming (1);
photos and videos (2); pins, undo, export and backups (3); note versions (4);
dates, calendar, inline links, reminders and web push (5); whiteboards and the Links tab (6);
friends and shared folders (7); quick capture, link previews and install polish (8).

Stage plan: 5 inline links, calendar, reminders and push · 6 whiteboards and Links tab ·
7 friends and shared folders · 8 quick capture, link previews, install polish · 9 final
check: a checklist of everything to test, plus any visual changes (added by the owner) · 10
texting number (moved last by the owner).

The spec lives with the owner; this repo follows its stage plan.

## What's in here

```
supabase/migrations/   database schema, row-level security, naming rules (run in Supabase)
src/shared/            the one message parser + naming rules + resolver (pure TypeScript;
                       the texting-number service will reuse these in stage 9)
src/lib/               local database (Dexie/IndexedDB), sync queue, search, actions
src/services/backend.ts  the only file that talks to Supabase (swap providers here)
src/ui/                screens and components
tests/                 parser, naming rules, resolver, sync queue, and database tests
tools/local-stack/     scripts the builder uses to test against a real Postgres (optional)
```

## 1. Set up Supabase (once, about 10 minutes)

1. Go to https://supabase.com, sign in, and click **New project**. Pick a name,
   a strong database password (save it in your password manager) and a region near you.
   The **Free** plan is fine.
2. When the project is ready, open **SQL Editor → New query**.
   Open `supabase/migrations/20261209000001_stage1.sql` from this repo, copy all of it,
   paste it into the editor and click **Run**. You should see "Success. No rows returned".
3. Open **Authentication → Sign In / Providers → Email**:
   - Leave **Email** on.
   - "Confirm email": leave it **on** if you want people to confirm their address, or turn it
     **off** for a friends-only app so sign-up logs straight in.
4. Open **Authentication → URL Configuration** and set **Site URL** to your app's address
   (step 2 below), e.g. `https://notes-abc.pages.dev`. Confirmation emails link there.
5. Open **Project Settings → API keys** (or the **Connect** button) and copy:
   - the **Project URL** (`https://xxxx.supabase.co`)
   - the **anon / publishable key** (safe to put in the app; row-level security protects the data).
   Never put the `service_role` / secret key in the app.

## 2. Put it online (Cloudflare Pages, free)

1. Push this repo to a GitHub repository you own (private is fine):
   ```
   git remote add origin https://github.com/YOU/notes-app.git
   git push -u origin main
   ```
2. In Cloudflare: **Workers & Pages → Create → Pages → Connect to Git**, pick the repo.
3. Build settings:
   - Framework preset: **None** (or Vite)
   - Build command: `npm run build`
   - Build output directory: `dist`
   - Environment variables (Production *and* Preview):
     - `VITE_SUPABASE_URL` = your Project URL
     - `VITE_SUPABASE_ANON_KEY` = your anon / publishable key
     - `NODE_VERSION` = `22`
4. Deploy. Every push to `main` redeploys automatically.

## 2b. Photo and video storage (Cloudflare R2, stage 2)

Photos and videos are stored in a private R2 bucket. The `media` Supabase Edge
Function (in `supabase/functions/media`) hands out short-lived upload/view links,
so the bucket keys never reach the phone.

1. Cloudflare dashboard → **R2 Object Storage** → turn it on (Cloudflare may ask for a
   payment method; the free tier is 10 GB stored, then $0.015 per GB a month, no download fees).
2. **Create bucket** → name `notes-media`, location Automatic, Standard storage.
3. Bucket → **Settings → CORS policy → Add/Edit**, paste:
   ```json
   [{ "AllowedOrigins": ["*"], "AllowedMethods": ["GET", "PUT", "HEAD"], "AllowedHeaders": ["*"], "ExposeHeaders": ["ETag"], "MaxAgeSeconds": 3600 }]
   ```
   (Links are signed and expire, so allowing any origin is safe.)
4. R2 overview → **Manage API tokens → Create API token**: permission **Object Read & Write**,
   apply to **notes-media** only. Copy the **Access Key ID** and **Secret Access Key**
   (shown once), and your **Account ID** (R2 overview page).
5. Supabase → **Edge Functions → Secrets** → add:
   `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET` (= `notes-media`).
6. Deploy the function if it isn't yet: `supabase functions deploy media --no-verify-jwt`
   (it checks the sign-in itself).

Until the secrets are set, photos still show on the phone that sent them and wait
in the upload queue; they upload as soon as storage is ready.

## 3. Install it on your phone

- **Android (Chrome):** open the site → menu ⋮ → **Install app** (or "Add to Home screen").
- **iPhone (Safari):** open the site → Share → **Add to Home Screen**.
Open it from the home-screen icon after installing, so it runs as an app and keeps its data.

## 4. Stage 1 checklist to try on your phone

1. Create an account (username = how friends will find you later).
2. Home chat: send `#ideas` → reply "Created folder "ideas"."
3. Send `#work` then `work *plan` on line 1 and `step one` on line 2 → note created with a bubble.
4. Send `ideas` then a second line → it switches to the ideas folder and adds the bubble.
5. Send `remember the milk` → not a folder or note name, so it goes into **main** and main opens.
6. In a folder or note, type `-` at the start of a line → a box asks for the list name;
   add items with the new-line button (↵) and more `- item` lines. Tap an item to cross it off.
7. Tap ⇄ to put the next bubble on the left. Hold a bubble → Edit, Merge into this,
   Move to the other side, Delete. After "Merge into this", send `+more text`.
8. Menu: the ⌄ button at the top right drops the tab list down the right side.
   Folders tab: hold a row → rename, move, color, icon, delete. `main` can't be renamed, moved or deleted.
9. Open a folder: the **Notes / Chat** switch at the top. Notes shows sub-folders in a row and the
   notes as sticky notes, 5 per row (+ makes a new one). Chat shows the folder's own chat with up to
   5 stickies across the top. Hold a sticky → rename, pin to top, move, delete. Pinned stickies come first.
10. Search from the home screen: titles, bubble text and checklist items; filters for type,
   folder and dates.
11. Airplane mode: send a few messages, close and reopen the app — they're still there.
    Turn the network back on — the dot at the top turns green when they're synced.
12. Sign in on a second device: everything appears there too.
13. Photos: tap the paperclip, pick photos/videos, add a caption, send. The bubble shows at once;
    "Preparing…" then "Uploading…" until it's done. Tap a photo for the full-screen viewer
    (pinch, double-tap, swipe, ⬇ for the original). Settings → Photos and videos shows the meter.

## Develop

```
npm install
cp .env.example .env.local   # fill in your Supabase URL and key
npm run dev                  # http://localhost:5173
npm test                     # all automated tests
npm run build                # production build in dist/
```

### Tests

- `tests/parser.test.ts` – message parsing (home chat, inline, checklists, brackets for texting).
- `tests/naming.test.ts` – naming rules.
- `tests/resolver.test.ts` – what each message does (lookup order 1–5, creation, merge, lists).
- `tests/sync.test.ts` – offline queue order, server rejection undoes the change locally, pulls.
- `tests/db/rls.test.ts` – runs the real migration in an in-process Postgres (PGlite) and checks that
  one user can never read or write another user's rows, plus main/central protection and naming.
- `tests/db/naming-parity.test.ts` – the app and the database agree on every naming rule.
- `tests/db/sharing.test.ts` – friends, invites, per-person permissions, moves out of a share,
  edit locks, offline edit conflicts, leaving/removing (with a full copy), and that a stranger can
  read nothing in any table even after two others share.

- `tests/undo.test.ts`, `tests/export.test.ts`, `tests/versions.test.ts` – stages 3 and 4.
- `tests/dates.test.ts`, `tests/reminders.test.ts` – date lines, calendar maths, when reminders fire, quiet hours.


## How sync works (short)

Every change is written to the phone's local database first and added to an ordered queue.
The queue sends one message at a time to `apply_batch` (one database transaction, checked by
row-level security and the naming rules). If the server refuses a message — for example two
devices created the same folder name offline — that message is undone on the device and its
reply says why. Server changes are pulled only when the queue is empty, so they never overwrite
unsent work. Deletions are logged in `sync_deletions` so other devices remove the same rows.

## Stage 1 notes and decisions

- Note titles are unique **within a folder** (they may repeat across folders). The spec implies this
  for the `folder title` lookup; the server enforces it.
- Inside a folder or note, a first line like `X *Y` is treated as a command only when `X` is an
  existing folder name; otherwise it's ordinary text (so "I love *stars" stays a message).
- The side-flip button is "sticky": the side stays until you flip again.
- Replies to messages are kept on the device that sent them (they are not synced).

## Stage 3 notes and decisions

- Undo keeps a short log on the device (what each message created) and deletes those rows,
  instead of soft-delete timestamps on the server. Same result, less database work.
- The weekly server backup was dropped for now (owner's choice). A weekly full-database backup
  to R2 was discussed for stage 7; it isn't in the spec, so it waits for the owner's OK.
  "Back up now" covers one person's own data.
- Keep-alive: the app's own Cloudflare Worker (`worker/index.js`, set up by `wrangler.jsonc`) calls
  `keep_alive()` with the public key twice a day (14:17 and 01:47 UTC). (The separate `notes-keepalive` Worker
  is no longer needed; it had ended up serving the app instead of the ping.)

## Stage 4 notes and decisions

- Versions are numbered by position ("v2 of 3"), so deleting one renumbers the rest.
- The version on screen is where new bubbles and merges go; messages sent from elsewhere go to the
  newest version. A bar shows when you're looking at an older one.
- `~` on its own inside an open note starts a new, empty version of that note.
- "Copy" copies bubbles, lists, photos and videos. Copied photos/videos are copied in storage by
  the `media` function (`copy` op) and count against the person who made the copy.
- Central notes have no versions (they have no title to name them by).

## Stage 5 notes and decisions

- **Dates** are `@` lines (`@12/25`, `@dec 25 3pm`, `@12/20-12/27`, `@fri 7pm dinner`, `@12/25 yearly`,
  `remind`, `remind 30m`). A date without a year is the coming one unless it was within the last 30 days.
  Words after a date on the same line stay as text. A date belongs to the bubble it came with (and so to
  that bubble's version); deleting the bubble or the version deletes it.
- **Inline links**: `#`, `*` or `@` typed after a space opens a small box; confirmed links show as chips
  above the composer (✓ exists, + will be created). They're stored in the bubble text as tokens with ids
  (`⟦n:<id>|plan⟧`), not in a separate `links` table — backlinks and search read the tokens. An inline date
  link also puts the note on the calendar.
- **Reminders**: the `notify` Edge Function runs every minute (pg_cron + pg_net), adds due reminders to each
  member's notification list and sends web push (VAPID, aes128gcm). Missed reminders are still sent for 6
  hours. Quiet hours hold pushes until they end; per-type switches; default time for all-day dates and
  default offset in Settings. The device's time zone is saved automatically.
- **Secrets** for push (VAPID keys, cron secret) live in Supabase Vault, not in this repo or the app;
  see `supabase/setup/notify.sql`. The app only has the public VAPID key (`src/services/push.ts`).
- `src/shared/{dates,links,reminders}.ts` are copied into `supabase/functions/notify/_shared` by
  `node tools/sync-shared.mjs`; a test fails if the copies drift.
- iPhone: web push needs "Add to Home Screen" first; the app shows how.

## Stage 6 notes and decisions

- **Whiteboards** use Excalidraw, loaded only when a board is opened (it's large), and save 1.5 s
  after the last change, plus when leaving. The board, a small preview and its text (for search)
  are stored in `whiteboards`; pictures dropped on a board are ordinary photo rows, so they sync,
  export and count against storage like any other photo. A board is created with the Whiteboard
  button (no `%` symbol, owner's choice). Whiteboard stickies show their drawing.
- **Links tab**: saved links live in their own folders (`link_folders`, `saved_links`), owner-only.
  Published Google Docs/Sheets open inside the app; other sites open in the browser (most sites
  refuse to be shown inside another app). "Share into a note" adds a link bubble.
- The offline cache leaves the whiteboard code out (it's fetched the first time a board opens and
  kept after that), which keeps the install small (about 1.1 MB).

## Stage 7 notes and decisions

- **Friends** by exact username. Asking someone who already asked you accepts. Profiles are only
  visible to yourself, friends (and people you've asked) and people you share a folder with.
- **Any folder** can be shared, including a sub-folder on its own (owner's choice); the main
  folder can't. Up to 20 people per folder (`app_status.max_members`). Only friends can be invited.
- Joining gives add, edit and delete by default; the folder's owner can switch each off per person,
  and can let someone invite. Only the owner renames, moves or deletes the shared folder itself;
  everyone can give it their own name (only they see it — a clash becomes "trip group").
- Things can't be moved out of a shared folder (the others would lose them).
- **Leaving** — or being removed by the owner, or the owner stopping sharing — gives that person a
  full copy of the folder as it is (owner's choice: "they keep a copy"), photos and videos included
  (their files are copied in storage on that person's next sync). Sub-folders they made inside the
  shared folder stay there with the owner.
- In shared folders bubbles sit on their author's side with names above other people's, and the
  flip button is hidden. Editing a bubble holds a lock (2 minutes without activity frees it).
- **Edit history** (owner's request): every earlier text of a bubble is kept (`entry_edits`), and
  "See edits" in an edited bubble's hold menu shows every version, who wrote it and when. When two
  edits clash (one made offline), the newest is shown and the other is in the history.
- Tap an earlier version in "See edits" to bring it back (the text it replaces stays in the history).
- **Deleted messages**: when someone else deletes a message you wrote, the next time you open the
  app it says who ("Sam deleted 2 of your messages") — not which message. It isn't pushed.
- In shared folders a note title may match a folder name (the database only checks titles within
  the folder there); the app still applies the stricter rule when you name things.
- Notifications: friend requests, invites, someone joining or leaving.
- **Look**: Kitt name and logo (the owner's raccoon art, "TGM" removed from the hat); folders show as folder icons with names underneath, 5 across on a phone; saved links show a 🔗; glossy buttons, frosted bars, spring animations; folder icons are
  glossy tiles with a pattern of their own; folders and sticky notes take any color.

## Speed (owner's report: sending and loading felt slow)

- Sync pulls everything in one request (`sync_pull`) instead of seventeen, and only writes rows
  that actually changed (re-writing unchanged rows redrew every screen on each sync). The
  "ask again a bit before the last change" window is 15 seconds, with a 5-minute one every
  10 minutes, instead of 2 minutes every time.
- Other devices hear about changes through Supabase Realtime (part of the Supabase plan) and sync
  within a second or two; the 30-second check stays as a backup.
- "Linked from" uses an index instead of reading every bubble; the Folders tab ranks folders from
  the newest 1,500 bubbles; bubbles only redraw when they change; time labels are cached.
- Measured on a slowed-down phone profile with 4,500 bubbles: sending in a note went from about
  2.5 s to under 1 s.

## Sign-up emails

- The confirmation link comes back to the app's own address. In Supabase → Authentication → URL
  Configuration, the Site URL must be the app's address (it was left at `http://localhost:3000`,
  so tapped links landed on a "not found" page), and the app's address must be in Redirect URLs.
- "Forgot password?" on the sign-in screen emails a link that comes back to Kitt's "Set a new
  password" screen; Settings → Account has "Change password".
- After creating an account the app waits on a "Check your email" screen and signs in by itself once
  the link has been tapped anywhere. A link that was already used says so and suggests signing in.

## Stage 8 notes and decisions

- **Quick capture**: on Android, "Share → Kitt" from any app (text, links, photos, videos) opens
  Kitt's home chat with it already in the typing box: send it as it is, or start the first line
  with `#folder` or `folder *note` like any message. Long-press the app icon for "Quick note",
  "Calendar" and "Folders". (iPhone has no share-to-web-app, so this is Android only.)
- **Link previews**: the `preview` Edge Function reads a page's title, description and picture
  (server-side, so it works for sites that block browsers), caches it for a week, and refuses
  private/local addresses. Previews show under the first web address in a bubble and on shared
  link bubbles; web addresses in bubbles are tappable. The cache is readable only by the function,
  so nobody can see which addresses others previewed. Costs nothing extra (Edge Function calls
  are within the free plan).
- **Install polish**: an Install button in Settings (and a one-time banner on the home screen) where
  the browser offers it, install screenshots, app shortcuts, and opening the already-open window
  for shares and shortcuts.
- On a phone, screens without a typing box (Folders, a folder's notes, Calendar, Links, Friends,
  Settings) have a tab bar at the bottom with Home first; chats have a "Home" button next to
  Folder / Note / Whiteboard. (Owner's request: getting back to the home chat was awkward.)
- The Folders tab shows folders as icons in a grid (owner's request), not the spec's list with
  previews and times.

