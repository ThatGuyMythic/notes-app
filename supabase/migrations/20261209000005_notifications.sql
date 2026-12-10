-- Stage 5: in-app notifications and web push.
--   push_subscriptions: one row per device that turned notifications on.
--   notifications:      the in-app list (reminders now; invites and friend requests in stage 7).
-- Rows in notifications are written by the "notify" Edge Function (service role);
-- people can only read theirs and mark them read.

create table public.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  user_agent  text,
  created_at  timestamptz not null default now(),
  last_ok_at  timestamptz
);
create index push_subscriptions_user on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;
create policy push_select on public.push_subscriptions for select to authenticated
  using (user_id = (select auth.uid()));
create policy push_insert on public.push_subscriptions for insert to authenticated
  with check (user_id = (select auth.uid()));
create policy push_delete on public.push_subscriptions for delete to authenticated
  using (user_id = (select auth.uid()));
revoke all on public.push_subscriptions from anon, authenticated;
grant select, insert, delete on public.push_subscriptions to authenticated;

-- Save this device's subscription (a device that signs in as someone else moves to them).
create function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text)
returns void language sql security definer set search_path = '' as $$
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
  values ((select auth.uid()), p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
        user_agent = excluded.user_agent, created_at = now();
$$;
revoke all on function public.save_push_subscription(text, text, text, text) from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text) to authenticated;

create table public.notifications (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  kind        text not null check (kind in ('reminder', 'invite', 'friend', 'system')),
  title       text not null,
  body        text not null default '',
  -- where tapping it goes, e.g. {"name":"note","id":"..."}
  route       jsonb,
  -- one notification per thing, e.g. "reminder:<date id>:2026-12-25"
  ref_key     text not null,
  created_at  timestamptz not null default now(),
  read_at     timestamptz,
  pushed_at   timestamptz,
  unique (user_id, ref_key)
);
create index notifications_user on public.notifications (user_id, created_at desc);
create index notifications_unpushed on public.notifications (created_at) where pushed_at is null;
alter table public.notifications enable row level security;
create policy notifications_select on public.notifications for select to authenticated
  using (user_id = (select auth.uid()));
create policy notifications_update on public.notifications for update to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy notifications_delete on public.notifications for delete to authenticated
  using (user_id = (select auth.uid()));
revoke all on public.notifications from anon, authenticated;
grant select, delete on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;

-- For the notify function (service role only): dates with a reminder that could
-- be due soon, with who should get them and their settings.
create function public.reminder_candidates()
returns table (
  date_id uuid, version_id uuid, start_date date, end_date date, start_time time, end_time time,
  repeats_yearly boolean, reminder_offset integer, created_at timestamptz,
  note_id uuid, note_title text, is_central boolean, folder_id uuid, folder_name text,
  entry_body text, recipients jsonb
)
language sql stable security definer set search_path = '' as $$
  select d.id, d.version_id, d.start_date, d.end_date, d.start_time, d.end_time,
         d.repeats_yearly, d.reminder_offset, d.created_at,
         n.id, n.title, n.is_central, f.id, f.name,
         e.body,
         (
           select coalesce(jsonb_agg(jsonb_build_object('user_id', u.uid, 'prefs', coalesce(s.prefs, '{}'::jsonb))), '[]'::jsonb)
           from unnest(private.folder_member_ids(f.id)) as u(uid)
           left join public.settings s on s.user_id = u.uid
           where not exists (
             -- a member who opted out of this folder's reminders (on it or a parent)
             with recursive chain(id, parent_folder_id, depth) as (
               select f.id, f.parent_folder_id, 0
               union all
               select p.id, p.parent_folder_id, c.depth + 1
               from public.folders p join chain c on p.id = c.parent_folder_id where c.depth < 64
             )
             select 1 from chain c join public.folder_members m on m.folder_id = c.id
             where m.user_id = u.uid and m.reminders_opt_out
           )
         )
  from public.note_dates d
  join public.note_versions v on v.id = d.version_id
  join public.notes n on n.id = v.note_id
  join public.folders f on f.id = n.folder_id
  left join public.entries e on e.id = d.entry_id
  where d.reminder
    and (d.repeats_yearly or d.start_date between current_date - 3 and current_date + 400);
$$;
revoke all on function public.reminder_candidates() from public, anon, authenticated;
grant execute on function public.reminder_candidates() to service_role;
