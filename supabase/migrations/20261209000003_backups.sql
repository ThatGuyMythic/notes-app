-- Stage 3: backups and keep-alive.
-- app_status holds a few facts the app shows in Settings: when the weekly
-- server backup last ran and when the keep-alive last ran. Only the backup job
-- (connecting as the database owner) writes it; signed-in users can read it.

create table if not exists public.app_status (
  key text primary key,
  value jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
alter table public.app_status enable row level security;
revoke all on public.app_status from anon, authenticated;
grant select on public.app_status to authenticated;
drop policy if exists app_status_select on public.app_status;
create policy app_status_select on public.app_status for select to authenticated using (true);

-- Daily keep-alive: a tiny write through the API so the free plan does not
-- pause the project after a quiet week. Callable with the public key; it can
-- only bump one timestamp, at most once a minute.
create or replace function public.keep_alive()
returns timestamptz
language sql
security definer
set search_path = ''
as $$
  insert into public.app_status (key, value, updated_at)
  values ('keep_alive', '{}'::jsonb, now())
  on conflict (key) do update set updated_at = now()
    where public.app_status.updated_at < now() - interval '1 minute'
  returning updated_at;
$$;
revoke all on function public.keep_alive() from public;
grant execute on function public.keep_alive() to anon, authenticated;

-- Database size, for the storage warning in Settings (the free plan allows 500 MB).
create or replace function public.db_size()
returns bigint
language sql
stable
security definer
set search_path = ''
as $$ select pg_database_size(current_database()); $$;
revoke all on function public.db_size() from public, anon;
grant execute on function public.db_size() to authenticated;
