# Kitt — security review brief

For whoever is hired to review Kitt's security and give it a final polish. Read
[HANDOFF.md](HANDOFF.md) first for how the app is built and run.

## What matters most

1. **One person can never read or change another person's data, except through a folder
   both of them are members of.** This is the owner's main requirement. Every rule for it
   lives in Postgres row-level security (`supabase/migrations/`), not in the app.
2. In a shared folder, members can only do what their permissions allow (add / edit /
   delete / invite). The owner can always do everything.
3. Secrets stay on the server (see HANDOFF.md → Secrets).
4. Photos and videos are only reachable by the people who can see the message they're in.

## How it's built (attack surface)

- **Browser → Supabase directly** with the public (publishable) key and the user's own
  token (JWT). Writes go through one RPC, `public.apply_batch(jsonb)`. It applies a list
  of insert/update/delete operations as the caller, so RLS and triggers decide.
  Reads go through `public.sync_pull` and plain table selects.
- **SECURITY DEFINER functions** callable by signed-in users (sharing, friends, invites,
  edit locks, push subscriptions, storage numbers): `acquire_edit_lock, clear_media_garbage,
  db_size, invite_to_folder, keep_alive, leave_folder, media_copy_source, my_folder_ids,
  my_friends, my_invites, my_media_garbage, release_edit_lock, remove_friend, remove_member,
  respond_folder_invite, respond_friend_request, save_push_subscription, send_friend_request,
  set_folder_reminders, set_member_permissions, set_my_folder_name, stop_sharing,
  username_available, username_problem, vault_status, vault_create, vault_unlock,
  vault_change_pin`. Each one checks `auth.uid()` itself. Please
  check that every one of them does this correctly. `keep_alive`, `username_available` and
  `username_problem` can also be called while signed out, by design.
- **Locked notes (end-to-end encrypted).** Code: `src/lib/vault.ts`, `src/lib/locks.ts`,
  `src/lib/biometric.ts`, migrations 16–17. A random 256-bit key (AES-GCM) seals message
  text, checklist items, edit history, whiteboards and photo/video files on the device. The
  key is wrapped by HKDF(PBKDF2-SHA256(PIN, 310k rounds) + a 32-byte server-held half). The
  server keeps a SHA-256 of an HMAC "proof" of the PIN and returns the half only for the
  right proof (`vault_unlock`), with growing waits after 5 wrong tries (`private.vault_try`).
  A one-time recovery code (120 bits, PBKDF2 100k) wraps the key a second way. Face ID /
  fingerprint uses a platform passkey's PRF output to wrap the key on that device only.
  Known limits worth reviewing: someone with full database access could brute-force a short
  PIN offline (the half and the proof hash are both there); names of locked notes/folders and
  photo file names stay readable; notes with photos from before locking can't be locked.
  Triggers refuse plain text in locked notes and wipe readable edit history when sealing.
- **Edge functions** (`supabase/functions/`):
  - `media`: checks the caller's token, then reads the media row *as the caller*, so RLS
    decides access, then returns signed R2 links (uploads last 1 hour, views 6 hours).
    Object keys are `u/<uploader_id>/<media_id>/<name>`.
  - `notify`: run every minute by pg_cron with a shared secret header; also has a
    `test` operation for a signed-in user's own devices.
  - `preview`: fetches web pages for link previews. It's a **server-side request forgery
    (SSRF) risk**: it allows http(s) on public hosts only, follows redirects by hand
    (checking each hop), and has a 768 KB / 6 s cap. Please check DNS-rebinding and
    IP-literal bypasses.
- **Sharing a folder** copies nothing; members get rows in `folder_members`. **Leaving**
  gives the member their own copy (`copy_subtree_for`), with photos copied via `media_copy_source`.
- **Usernames** are checked server-side by `private.name_is_banned` (curse words, slurs
  and bodily-function words, numbers-for-letters too) in a trigger on `public.profiles`.
- **The device** keeps a full copy of the user's reachable data in IndexedDB (not
  encrypted) for offline use. "Sign out" removes it. If a sign-in simply expires, the data
  is kept so unsent changes can upload after signing back in.

## What's been checked already

- Automated tests (`npm test`, 197 tests). `tests/db/rls.test.ts`, `sharing.test.ts` and
  `names.test.ts` run against a real Postgres. They check that users can't see each other's
  data, that shared-folder permissions hold, the protected records (main folder, central
  notes), signed-out access, and the username rules.
- Browser tests for every feature at phone and desktop size (`tools/local-stack/*.py`).
- Supabase's own security advisor, run Dec 11, 2026 (findings below).
- The git history has been scanned for secrets (none found).

## Known issues and open questions (please review, fix or advise)

| # | Issue | Notes |
|---|---|---|
| 1 | Dependency advisories (`npm audit`: 2 high, 4 moderate, 1 low) | All are inside the whiteboard editor (`@excalidraw/excalidraw` → mermaid, dompurify, nanoid, katex, uuid). They mostly concern pasting Mermaid diagrams. `npm audit fix` pulls in more issues, and the full fix is a major version change of Excalidraw, so it was left for review |
| 2 | No security headers | No Content-Security-Policy, `frame-ancestors`, Referrer-Policy or Permissions-Policy yet. They'd be added in `worker/index.js` (or a `_headers` file). The app embeds published Google Docs in an iframe and loads link-preview images from anywhere, so the CSP needs care |
| 3 | Leaked-password protection is off | Supabase Auth setting (HaveIBeenPwned check). Minimum password length is 8 |
| 4 | `pg_net` extension lives in the `public` schema | Supabase advisor warning. Used by the cron job |
| 5 | Two tables have RLS on with no policies (`link_previews`, `media_garbage`) | Intentional: only SECURITY DEFINER functions touch them. Please confirm |
| 6 | Signed-in users can write `created_at` on their own profile row | Harmless as far as known. `username` changes are guarded by the name-rules trigger |
| 7 | Display names (and nicknames, which are private) aren't filtered for rude words | Only usernames are, by the owner's request |
| 8 | No rate limits of Kitt's own on `apply_batch`, invites or friend requests | Relies on Supabase defaults. Auth email limit is 30/hour |
| 9 | Free Supabase plan: no automatic database backups | The app has Settings → Back up now (zip on the device). Pro adds daily backups |
| 10 | After a sign-in expires, a sync attempt can still fire and get 401s | No data is exposed; it's noise in the logs |
| 11 | The old `workers.dev` address still serves the app code | It only shows the "moved" screen. It could be retired later |

## Ground rules for testing

- Test against the local stack or a Supabase **branch**, not production, wherever possible.
- If production must be touched, use your own test accounts (not the owner's or friends')
  and delete them afterwards.
- Report findings ranked by severity, with steps to reproduce and a suggested fix.
