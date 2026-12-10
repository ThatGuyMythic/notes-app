-- Stage 6: whiteboards and the Links tab.

-- A whiteboard is a note of type 'whiteboard' (no versions) plus its drawing.
create table public.whiteboards (
  note_id        uuid primary key references public.notes(id) on delete cascade,
  scene_json     jsonb not null default '{}'::jsonb,
  -- small picture of the drawing for lists (data: URL)
  preview_image  text,
  -- the drawing's text, for search
  search_text    text not null default '',
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index whiteboards_updated on public.whiteboards (updated_at);

create function private.whiteboards_check() returns trigger
language plpgsql set search_path = '' as $$
begin
  if not exists (select 1 from public.notes n where n.id = new.note_id and n.type = 'whiteboard') then
    raise exception 'A drawing must belong to a whiteboard note' using errcode = '23514';
  end if;
  if pg_column_size(new.scene_json) > 20000000 then
    raise exception 'That whiteboard is too big to save (20 MB)' using errcode = '54000';
  end if;
  return new;
end $$;
create trigger touch before insert or update on public.whiteboards for each row execute function private.touch();
create trigger a_rules before insert or update on public.whiteboards for each row execute function private.whiteboards_check();
create trigger z_log before delete on public.whiteboards for each row execute function private.log_deletion();

alter table public.whiteboards enable row level security;
create policy whiteboards_select on public.whiteboards for select to authenticated using (private.can_access_note(note_id));
create policy whiteboards_insert on public.whiteboards for insert to authenticated with check (private.can_access_note(note_id));
create policy whiteboards_update on public.whiteboards for update to authenticated
  using (private.can_access_note(note_id)) with check (private.can_access_note(note_id));
create policy whiteboards_delete on public.whiteboards for delete to authenticated using (private.can_access_note(note_id));
revoke all on public.whiteboards from anon, authenticated;
grant select, insert, update, delete on public.whiteboards to authenticated;

-- Links tab: personal link folders (nesting allowed) and saved links.
create table public.link_folders (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  parent_id   uuid references public.link_folders(id) on delete cascade,
  name        text not null,
  color       text not null default '#5aa9e6',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create unique index link_folders_name on public.link_folders (user_id, lower(name));
create index link_folders_updated on public.link_folders (updated_at);

create table public.saved_links (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  link_folder_id  uuid references public.link_folders(id) on delete cascade,
  title           text not null,
  url             text not null check (url ~* '^https?://'),
  icon            text,
  view_mode       text not null default 'auto' check (view_mode in ('auto', 'embed', 'browser')),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index saved_links_updated on public.saved_links (updated_at);

create function private.link_folders_check() returns trigger
language plpgsql set search_path = '' as $$
declare problem text; cur uuid; depth int := 0;
begin
  problem := private.name_problem(new.name);
  if problem is not null then
    raise exception 'NAMING: %', problem using errcode = 'P0001';
  end if;
  if exists (select 1 from public.link_folders f where f.user_id = new.user_id and f.id <> new.id and lower(f.name) = lower(new.name)) then
    raise exception 'NAMING: A link folder named "%" already exists', new.name using errcode = 'P0001';
  end if;
  -- the parent must be the same person's, and not inside this folder
  cur := new.parent_id;
  while cur is not null and depth < 64 loop
    if cur = new.id then
      raise exception 'A folder can''t go inside itself' using errcode = 'P0001';
    end if;
    select f.parent_id into cur from public.link_folders f where f.id = cur and f.user_id = new.user_id;
    if not found then
      raise exception 'That link folder doesn''t exist' using errcode = 'P0001';
    end if;
    depth := depth + 1;
  end loop;
  return new;
end $$;
create trigger touch before insert or update on public.link_folders for each row execute function private.touch();
create trigger a_rules before insert or update on public.link_folders for each row execute function private.link_folders_check();
create trigger z_log before delete on public.link_folders for each row execute function private.log_deletion();
create trigger touch before insert or update on public.saved_links for each row execute function private.touch();
create trigger z_log before delete on public.saved_links for each row execute function private.log_deletion();

alter table public.link_folders enable row level security;
alter table public.saved_links enable row level security;
create policy link_folders_own on public.link_folders for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy saved_links_own on public.saved_links for all to authenticated
  using (user_id = (select auth.uid()))
  with check (
    user_id = (select auth.uid())
    and (link_folder_id is null or exists (select 1 from public.link_folders f where f.id = link_folder_id and f.user_id = (select auth.uid())))
  );
revoke all on public.link_folders, public.saved_links from anon, authenticated;
grant select, insert, update, delete on public.link_folders, public.saved_links to authenticated;

-- deletions reach other devices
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
  elsif tg_table_name = 'note_dates' then
    select n.folder_id into fid
    from public.note_versions v join public.notes n on n.id = v.note_id
    where v.id = old.version_id;
  elsif tg_table_name = 'whiteboards' then
    select n.folder_id into fid from public.notes n where n.id = old.note_id;
  elsif tg_table_name in ('saved_links', 'link_folders') then
    -- personal: only the owner's devices
    insert into public.sync_deletions (table_name, row_id, visible_to)
    values (tg_table_name, old.id::text, array[old.user_id]);
    return old;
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
      -- whiteboards are keyed by note_id; everything else by id
      values (tg_table_name, coalesce(to_jsonb(old) ->> 'id', to_jsonb(old) ->> 'note_id'), members);
    end if;
  end if;
  return old;
end $$;



-- apply_batch can write whiteboards and links
create or replace function public.apply_batch(ops jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  op jsonb; t text; keycol text; cols text; kind text;
  allowed constant text[] := array['folders','notes','note_versions','entries','entry_items','settings','profiles','media','note_dates','whiteboards','saved_links','link_folders'];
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
    keycol := case when t = 'settings' then 'user_id' when t = 'whiteboards' then 'note_id' else 'id' end;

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


-- Each note (sticky) can have its own color; null = the automatic one.
alter table public.notes add column color text check (color is null or color ~ '^#[0-9a-fA-F]{6}$');
