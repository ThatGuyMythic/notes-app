-- Account roles, for features only some accounts get (like Games while it's being tried out).
-- People can read their own role; nobody can set roles from the app (only from the database).
create table public.app_roles (
  user_id    uuid primary key references auth.users(id) on delete cascade,
  role       text not null check (role in ('admin')),
  created_at timestamptz not null default now()
);
alter table public.app_roles enable row level security;
create policy app_roles_read_own on public.app_roles for select to authenticated
  using (user_id = (select auth.uid()));
revoke all on public.app_roles from anon, authenticated;
grant select on public.app_roles to authenticated;

-- The owner's two accounts (Mythic and admin). Does nothing where they don't exist.
insert into public.app_roles (user_id, role)
select id, 'admin' from auth.users
where id in ('318831dc-275c-457c-a455-83b8cfe75813', '5c2f1c7a-530e-40ca-9220-5d26354af182')
on conflict (user_id) do nothing;
