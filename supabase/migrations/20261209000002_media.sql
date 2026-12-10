-- =====================================================================
-- Stage 2: media (photos and videos).
-- Files live in object storage (Cloudflare R2) under
--   u/<uploader_id>/<media_id>/<name>
-- The keys are built from the row by the `media` edge function, so a row
-- can never point at another person's files. Rows follow the same access
-- rules as the bubble (or whiteboard note) they belong to.
-- =====================================================================

create table public.media (
  id            uuid primary key default gen_random_uuid(),
  entry_id      uuid references public.entries(id) on delete cascade,
  note_id       uuid references public.notes(id) on delete cascade, -- whiteboards (stage 6)
  uploader_id   uuid not null references public.profiles(id) on delete cascade,
  type          text not null check (type in ('image', 'video')),
  mime          text not null default '',
  position      int  not null default 0,
  -- file name of the original, e.g. "original.jpg"
  original_name text not null,
  -- display copies: { "<size>": { "w": int, "h": int, "files": { "avif"|"webp": { "name": text, "bytes": int } } } }
  display       jsonb not null default '{}'::jsonb,
  width         int,
  height        int,
  duration_ms   int,
  size_bytes    bigint not null default 0,  -- the original
  display_bytes bigint not null default 0,  -- all display copies together
  placeholder   text,                        -- tiny blurred preview (data URL)
  caption       text,
  lossless      boolean not null default false,
  status        text not null default 'pending' check (status in ('pending', 'ready')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint media_has_one_owner check ((entry_id is null) <> (note_id is null)),
  constraint media_name_safe check (original_name ~ '^[a-z0-9][a-z0-9._-]{0,63}$')
);
create index media_entry on public.media (entry_id);
create index media_note on public.media (note_id);
create index media_uploader on public.media (uploader_id);
create index media_updated on public.media (updated_at);

-- Files to remove from storage after their row is deleted (read only by the edge function).
create table public.media_garbage (
  id          bigserial primary key,
  uploader_id uuid not null,
  media_id    uuid not null,
  names       text[] not null,
  created_at  timestamptz not null default now()
);

create function private.can_access_media(eid uuid, nid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when eid is not null then private.can_access_entry(eid)
    when nid is not null then private.can_access_note(nid)
    else false
  end;
$$;

create function private.media_before_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.uploader_id <> old.uploader_id or new.created_at <> old.created_at
     or new.original_name <> old.original_name or new.type <> old.type then
    raise exception 'That field can''t be changed' using errcode = 'P0001';
  end if;
  return new;
end $$;

create function private.media_collect_garbage() returns trigger
language plpgsql security definer set search_path = '' as $$
declare names text[];
begin
  select array_agg(distinct f ->> 'name') into names
  from jsonb_each(old.display) d(size, v), jsonb_each(v -> 'files') x(fmt, f)
  where f ? 'name';
  insert into public.media_garbage (uploader_id, media_id, names)
  values (old.uploader_id, old.id, array_append(coalesce(names, '{}'), old.original_name));
  return old;
end $$;

create trigger touch before insert or update on public.media for each row execute function private.touch();
create trigger a_rules before update on public.media for each row execute function private.media_before_update();
create trigger y_garbage before delete on public.media for each row execute function private.media_collect_garbage();
create trigger z_log before delete on public.media for each row execute function private.log_deletion();

-- log_deletion learns about media rows
create or replace function private.log_deletion() returns trigger
language plpgsql security definer set search_path = '' as $$
declare fid uuid; members uuid[];
begin
  if tg_table_name = 'folders' then
    fid := old.id;
  elsif tg_table_name = 'notes' then
    fid := old.folder_id;
  elsif tg_table_name = 'note_versions' then
    select n.folder_id into fid from public.notes n where n.id = old.note_id;
  elsif tg_table_name = 'entries' then
    select n.folder_id into fid
    from public.note_versions v join public.notes n on n.id = v.note_id
    where v.id = old.version_id;
  elsif tg_table_name = 'entry_items' then
    select n.folder_id into fid
    from public.entries e
    join public.note_versions v on v.id = e.version_id
    join public.notes n on n.id = v.note_id
    where e.id = old.entry_id;
  elsif tg_table_name = 'media' then
    if old.entry_id is not null then
      select n.folder_id into fid
      from public.entries e
      join public.note_versions v on v.id = e.version_id
      join public.notes n on n.id = v.note_id
      where e.id = old.entry_id;
    else
      select n.folder_id into fid from public.notes n where n.id = old.note_id;
    end if;
  end if;
  if fid is not null then
    members := private.folder_member_ids(fid);
    if cardinality(members) > 0 then
      insert into public.sync_deletions (table_name, row_id, visible_to)
      values (tg_table_name, old.id::text, members);
    end if;
  end if;
  return old;
end $$;

alter table public.media enable row level security;
alter table public.media_garbage enable row level security; -- no policies: server only

create policy media_select on public.media for select to authenticated
  using (private.can_access_media(entry_id, note_id));
create policy media_insert on public.media for insert to authenticated
  with check (uploader_id = (select auth.uid()) and private.can_access_media(entry_id, note_id));
create policy media_update on public.media for update to authenticated
  using (private.can_access_media(entry_id, note_id)) with check (private.can_access_media(entry_id, note_id));
create policy media_delete on public.media for delete to authenticated
  using (private.can_access_media(entry_id, note_id));

grant select, insert, update, delete on public.media to authenticated;
revoke all on public.media, public.media_garbage from anon;
revoke all on public.media_garbage from authenticated;

-- How much this user has stored (originals vs display copies).
create function public.my_storage() returns table (originals bigint, display bigint, files bigint)
language sql stable security invoker set search_path = '' as $$
  select coalesce(sum(size_bytes), 0)::bigint, coalesce(sum(display_bytes), 0)::bigint, count(*)::bigint
  from public.media where uploader_id = (select auth.uid());
$$;
revoke all on function public.my_storage() from public, anon;
grant execute on function public.my_storage() to authenticated;

-- apply_batch can now write media rows
create or replace function public.apply_batch(ops jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  op jsonb; t text; keycol text; cols text; kind text;
  allowed constant text[] := array['folders','notes','note_versions','entries','entry_items','settings','profiles','media'];
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  if jsonb_typeof(ops) <> 'array' then
    raise exception 'BAD_OP: ops must be an array' using errcode = '22023';
  end if;
  for op in select value from jsonb_array_elements(ops) loop
    t := op ->> 't';
    kind := op ->> 'op';
    if t is null or not (t = any (allowed)) then
      raise exception 'BAD_OP: unknown table %', t using errcode = '22023';
    end if;
    keycol := case when t = 'settings' then 'user_id' else 'id' end;

    if kind = 'delete' then
      execute format('delete from public.%I where %I = $1', t, keycol) using (op ->> 'id')::uuid;

    elsif kind in ('insert', 'update') then
      select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into cols
      from pg_attribute a
      where a.attrelid = format('public.%I', t)::regclass
        and a.attnum > 0 and not a.attisdropped
        and a.attname <> 'updated_at'
        and (op -> 'row') ? a.attname
        and (kind = 'insert' or a.attname <> keycol);
      if cols is null then
        raise exception 'BAD_OP: empty row' using errcode = '22023';
      end if;
      if kind = 'insert' then
        execute format(
          'insert into public.%I (%s) select %s from jsonb_populate_record(null::public.%I, $1) on conflict (%I) do nothing',
          t, cols, cols, t, keycol) using op -> 'row';
      else
        execute format(
          'update public.%I set (%s) = (select %s from jsonb_populate_record(null::public.%I, $1)) where %I = $2',
          t, cols, cols, t, keycol) using op -> 'row', (op -> 'row' ->> keycol)::uuid;
      end if;
    else
      raise exception 'BAD_OP: unknown op %', kind using errcode = '22023';
    end if;
  end loop;
end $$;

-- The edge function reads and clears the caller's own cleanup list through
-- these, so it never needs the service-role key.
create function public.my_media_garbage(max_rows int default 100)
returns table (id bigint, media_id uuid, names text[])
language sql stable security definer set search_path = '' as $$
  select g.id, g.media_id, g.names from public.media_garbage g
  where g.uploader_id = (select auth.uid())
  order by g.id
  limit least(greatest(max_rows, 1), 500);
$$;

create function public.clear_media_garbage(ids bigint[]) returns void
language sql security definer set search_path = '' as $$
  delete from public.media_garbage g where g.id = any (ids) and g.uploader_id = (select auth.uid());
$$;

revoke all on function public.my_media_garbage(int), public.clear_media_garbage(bigint[]) from public, anon;
grant execute on function public.my_media_garbage(int), public.clear_media_garbage(bigint[]) to authenticated;
