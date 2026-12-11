-- Gathering notes: search a word, "Make a note", and the note's chat shows every
-- message anywhere with that word (kept up to date), plus whatever is typed in the note.
-- Messages stay where they were written; ones you take out are remembered here.

alter table public.notes
  add column search_query text check (search_query is null or length(btrim(search_query)) between 1 and 100),
  add column search_hidden uuid[] not null default '{}';

-- leaving a shared folder keeps gathering notes gathering in your copy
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
  insert into public.notes (id, folder_id, author_id, type, title, is_central, pinned, color, created_at, search_query, search_hidden)
  select c.new, (select new from _copy_map where old = n.folder_id), n.author_id, n.type, n.title, n.is_central, n.pinned, n.color, n.created_at, n.search_query, n.search_hidden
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
