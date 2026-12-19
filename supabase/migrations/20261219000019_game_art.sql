-- Game art drawn in the in-game drawing tool (admin only). Each picture is a small PNG kept as a
-- data URL (a 32x48 picture is ~1-2 KB). Everyone signed in can read them (the game shows them);
-- only accounts with the admin role can add, change or remove them.
create table public.game_art (
  game       text not null check (game ~ '^[a-z0-9-]+$'),
  art_id     text not null check (art_id ~ '^[a-z0-9_]+$'),
  png        text not null check (png like 'data:image/png;base64,%' and length(png) < 400000),
  version    int  not null default 1,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users(id) on delete set null default auth.uid(),
  primary key (game, art_id)
);
alter table public.game_art enable row level security;

-- (admins can read their own app_roles row, so this check works under their own rights)
create policy game_art_read on public.game_art for select to authenticated using (true);
create policy game_art_admin_insert on public.game_art for insert to authenticated
  with check (exists (select 1 from public.app_roles r where r.user_id = (select auth.uid()) and r.role = 'admin'));
create policy game_art_admin_update on public.game_art for update to authenticated
  using (exists (select 1 from public.app_roles r where r.user_id = (select auth.uid()) and r.role = 'admin'))
  with check (exists (select 1 from public.app_roles r where r.user_id = (select auth.uid()) and r.role = 'admin'));
create policy game_art_admin_delete on public.game_art for delete to authenticated
  using (exists (select 1 from public.app_roles r where r.user_id = (select auth.uid()) and r.role = 'admin'));
revoke all on public.game_art from anon, authenticated;
grant select, insert, update, delete on public.game_art to authenticated;

-- Each save bumps the version (so the game knows to reload it) and records who and when.
create function private.game_art_touch() returns trigger language plpgsql as $$
begin
  new.version := old.version + 1;
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;
create trigger game_art_touch before update on public.game_art
  for each row execute function private.game_art_touch();
