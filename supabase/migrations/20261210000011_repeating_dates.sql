-- Repeating dates: every day, weekdays, weekends, weekly, monthly (yearly stays
-- repeats_yearly), optionally until a day. The notify function sends one
-- reminder per occurrence (its ref_key includes the day).

alter table public.note_dates
  add column repeat text check (repeat in ('daily', 'weekdays', 'weekends', 'weekly', 'monthly')),
  add column repeat_until date,
  add constraint repeat_not_both check (not (repeat is not null and repeats_yearly)),
  add constraint repeat_single_day check (repeat is null or end_date is null),
  add constraint repeat_until_after_start check (repeat_until is null or repeat_until >= start_date);

drop function public.reminder_candidates();
create function public.reminder_candidates()
returns table (
  date_id uuid, version_id uuid, start_date date, end_date date, start_time time, end_time time,
  repeats_yearly boolean, repeat text, repeat_until date, reminder_offset integer, created_at timestamptz,
  note_id uuid, note_title text, is_central boolean, folder_id uuid, folder_name text,
  entry_body text, recipients jsonb
)
language sql stable security definer set search_path = '' as $$
  select d.id, d.version_id, d.start_date, d.end_date, d.start_time, d.end_time,
         d.repeats_yearly, d.repeat, d.repeat_until, d.reminder_offset, d.created_at,
         n.id, n.title, n.is_central, f.id, f.name,
         e.body,
         (
           select coalesce(jsonb_agg(jsonb_build_object('user_id', u.uid, 'prefs', coalesce(s.prefs, '{}'::jsonb))), '[]'::jsonb)
           from unnest(private.folder_member_ids(f.id)) as u(uid)
           left join public.settings s on s.user_id = u.uid
           where not exists (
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
    and (d.repeat_until is null or d.repeat_until >= current_date - 3)
    and (d.repeats_yearly or d.repeat is not null or d.start_date between current_date - 3 and current_date + 400);
$$;
revoke all on function public.reminder_candidates() from public, anon, authenticated;
grant execute on function public.reminder_candidates() to service_role;

-- leaving a shared folder keeps repeats in the copy
create or replace function private.copy_subtree_for(p_root uuid, uid uuid, root_name text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare rec record; new_root uuid; nm text; m record;
begin
  perform set_config('app.copying', 'on', true);
  create temp table if not exists _copy_map (old uuid primary key, new uuid not null, kind text not null) on commit drop;
  delete from _copy_map;
  insert into _copy_map select t.id, gen_random_uuid(), 'f' from private.subtree(p_root) t;
  select new into new_root from _copy_map where old = p_root;

  for rec in select f.*, t.depth from private.subtree(p_root) t join public.folders f on f.id = t.id order by t.depth loop
    nm := private.free_folder_name(uid, case when rec.id = p_root then root_name else rec.name end, 'copy');
    insert into public.folders (id, owner_id, parent_folder_id, name, color, avatar, pinned, is_shared, is_main, created_at)
    values ((select new from _copy_map where old = rec.id), uid,
            case when rec.id = p_root then null else (select new from _copy_map where old = rec.parent_folder_id) end,
            nm, rec.color, rec.avatar, rec.pinned, false, false, rec.created_at);
  end loop;

  insert into _copy_map select n.id, gen_random_uuid(), 'n'
  from public.notes n where n.folder_id in (select old from _copy_map where kind = 'f');
  insert into public.notes (id, folder_id, author_id, type, title, is_central, pinned, color, created_at)
  select c.new, (select new from _copy_map where old = n.folder_id), n.author_id, n.type, n.title, n.is_central, n.pinned, n.color, n.created_at
  from public.notes n join _copy_map c on c.old = n.id;

  insert into _copy_map select v.id, gen_random_uuid(), 'v'
  from public.note_versions v where v.note_id in (select old from _copy_map where kind = 'n');
  insert into public.note_versions (id, note_id, version_number, label, is_current, created_at)
  select c.new, (select new from _copy_map where old = v.note_id), v.version_number, v.label, v.is_current, v.created_at
  from public.note_versions v join _copy_map c on c.old = v.id;

  insert into _copy_map select e.id, gen_random_uuid(), 'e'
  from public.entries e where e.version_id in (select old from _copy_map where kind = 'v');
  insert into public.entries (id, version_id, author_id, side, type, body, created_at, edited_at)
  select c.new, (select new from _copy_map where old = e.version_id), e.author_id, e.side, e.type, e.body, e.created_at, e.edited_at
  from public.entries e join _copy_map c on c.old = e.id;

  insert into public.entry_items (entry_id, text, done, position, created_at)
  select (select new from _copy_map where old = i.entry_id), i.text, i.done, i.position, i.created_at
  from public.entry_items i where i.entry_id in (select old from _copy_map where kind = 'e');

  insert into public.note_dates (version_id, entry_id, start_date, end_date, start_time, end_time, repeats_yearly, repeat, repeat_until, reminder, reminder_offset, created_at)
  select (select new from _copy_map where old = d.version_id), (select new from _copy_map where old = d.entry_id),
         d.start_date, d.end_date, d.start_time, d.end_time, d.repeats_yearly, d.repeat, d.repeat_until, d.reminder, d.reminder_offset, d.created_at
  from public.note_dates d where d.version_id in (select old from _copy_map where kind = 'v');

  insert into _copy_map select md.id, gen_random_uuid(), 'm'
  from public.media md
  where md.entry_id in (select old from _copy_map where kind = 'e') or md.note_id in (select old from _copy_map where kind = 'n');
  insert into public.media (id, entry_id, note_id, uploader_id, type, mime, position, original_name, display, width, height,
                            duration_ms, size_bytes, display_bytes, placeholder, caption, lossless, status, created_at, copy_of)
  select c.new, (select new from _copy_map where old = md.entry_id), (select new from _copy_map where old = md.note_id), uid,
         md.type, md.mime, md.position, md.original_name, md.display, md.width, md.height, md.duration_ms, md.size_bytes,
         md.display_bytes, md.placeholder, md.caption, md.lossless, 'pending', md.created_at, md.id
  from public.media md join _copy_map c on c.old = md.id;

  insert into public.whiteboards (note_id, scene_json, preview_image, search_text, created_at)
  select (select new from _copy_map where old = w.note_id),
         jsonb_set(w.scene_json, '{files}', coalesce((
           select jsonb_object_agg(k.key, coalesce((select to_jsonb(new) from _copy_map where old::text = k.value #>> '{}'), k.value))
           from jsonb_each(coalesce(w.scene_json -> 'files', '{}'::jsonb)) k), '{}'::jsonb)),
         w.preview_image, w.search_text, w.created_at
  from public.whiteboards w where w.note_id in (select old from _copy_map where kind = 'n');

  -- links inside bubbles point at the copies
  for m in select old, new, kind from _copy_map where kind in ('f', 'n') loop
    update public.entries e
    set body = replace(e.body, '⟦' || m.kind || ':' || m.old || '|', '⟦' || m.kind || ':' || m.new || '|')
    where e.id in (select new from _copy_map where kind = 'e') and strpos(e.body, m.old::text) > 0;
  end loop;
  return new_root;
end $$;
