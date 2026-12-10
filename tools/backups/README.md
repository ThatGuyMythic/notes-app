# notes-backups

Weekly encrypted backups of the notes app database, made by GitHub Actions
(`.github/workflows/backup.yml`). The same workflow pings the database every
day so the free Supabase plan does not pause it.

Each file in `backups/` is `YYYY-MM-DD.tar.gz.gpg`: your folders, notes, lists,
media records and sign-in accounts. Photos and videos themselves are not in
here; use **Settings → Back up now** in the app for those.

## Open a backup

    gpg --decrypt backups/2026-12-13.tar.gz.gpg > backup.tar.gz   # asks for the passphrase
    tar -xzf backup.tar.gz                                          # app.sql and auth.sql

## Restore into a new, empty Supabase project

1. Create the project, then with `psql` (Session pooler connection string)
   run `auth.sql` first, then `app.sql`, then `relink.sql` from this repo
   (it re-attaches the sign-up rule to Supabase's own accounts table).
2. Re-deploy the `media` Edge Function and its secrets (see the app README).
3. Point the app's `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` at the new project.

Without the passphrase a backup cannot be opened, by anyone.
