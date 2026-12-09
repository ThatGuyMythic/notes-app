-- =====================================================================
-- Stage 1 schema: accounts, folders, notes, versions (v1 only), entries,
-- checklists, settings, row-level security, naming rules, sync support.
--
-- Access model: a user can reach a folder if they have a row in
-- folder_members for that folder or any folder above it. Every folder
-- gets an "owner" member row automatically, so stage 7 (shared folders)
-- only has to add more member rows; the policies below stay the same.
-- =====================================================================

create schema if not exists private;
grant usage on schema private to authenticated;

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------

create table public.profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  username     text not null,
  display_name text not null default '',
  avatar       text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint username_format check (username ~ '^[a-z0-9_]{3,20}$')
);
create unique index profiles_username_key on public.profiles (lower(username));

create table public.folders (
  id               uuid primary key default gen_random_uuid(),
  owner_id         uuid not null references public.profiles(id) on delete cascade,
  parent_folder_id uuid references public.folders(id) on delete cascade,
  name             text not null,
  color            text not null default '#7aa7d9',
  avatar           text,
  pinned           boolean not null default false,
  is_shared        boolean not null default false,
  is_main          boolean not null default false,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint main_is_top_level check (not is_main or parent_folder_id is null),
  constraint not_own_parent check (parent_folder_id is distinct from id)
);
create unique index folders_one_main   on public.folders (owner_id) where is_main;
create unique index folders_owner_name on public.folders (owner_id, lower(name));
create index folders_parent on public.folders (parent_folder_id);
create index folders_updated on public.folders (updated_at);

create table public.folder_members (
  folder_id         uuid not null references public.folders(id) on delete cascade,
  user_id           uuid not null references public.profiles(id) on delete cascade,
  role              text not null default 'member' check (role in ('owner', 'member')),
  can_add           boolean not null default true,
  can_edit          boolean not null default true,
  can_delete        boolean not null default true,
  can_invite        boolean not null default false,
  display_name      text,
  reminders_opt_out boolean not null default false,
  joined_at         timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  primary key (folder_id, user_id)
);
create index folder_members_user on public.folder_members (user_id);

create table public.notes (
  id          uuid primary key default gen_random_uuid(),
  folder_id   uuid not null references public.folders(id) on delete cascade,
  author_id   uuid not null references public.profiles(id) on delete cascade,
  type        text not null default 'chat' check (type in ('chat', 'whiteboard')),
  title       text,
  is_central  boolean not null default false,
  pinned      boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint central_shape check (
    (is_central and title is null and type = 'chat') or (not is_central and title is not null)
  )
);
create unique index notes_one_central     on public.notes (folder_id) where is_central;
create unique index notes_title_in_folder on public.notes (folder_id, lower(title)) where title is not null;
create index notes_updated on public.notes (updated_at);

create table public.note_versions (
  id             uuid primary key default gen_random_uuid(),
  note_id        uuid not null references public.notes(id) on delete cascade,
  version_number int  not null default 1 check (version_number > 0),
  label          text,
  is_current     boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (note_id, version_number)
);
create unique index note_versions_one_current on public.note_versions (note_id) where is_current;
create index note_versions_updated on public.note_versions (updated_at);

create table public.entries (
  id          uuid primary key default gen_random_uuid(),
  version_id  uuid not null references public.note_versions(id) on delete cascade,
  author_id   uuid not null references public.profiles(id) on delete cascade,
  side        text not null default 'right' check (side in ('left', 'right')),
  type        text not null default 'text' check (type in ('text', 'checklist', 'media', 'link')),
  body        text not null default '',
  created_at  timestamptz not null default now(),
  edited_at   timestamptz,
  updated_at  timestamptz not null default now(),
  -- a checklist entry keeps its (required) list name in body
  constraint checklist_has_name check (type <> 'checklist' or length(btrim(body)) > 0)
);
create index entries_version on public.entries (version_id);
create index entries_updated on public.entries (updated_at);

create table public.entry_items (
  id          uuid primary key default gen_random_uuid(),
  entry_id    uuid not null references public.entries(id) on delete cascade,
  text        text not null,
  done        boolean not null default false,
  position    int not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index entry_items_entry on public.entry_items (entry_id);
create index entry_items_updated on public.entry_items (updated_at);

create table public.settings (
  user_id    uuid primary key references public.profiles(id) on delete cascade,
  prefs      jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

-- Hard deletes are logged here so a user's other devices can remove the
-- same rows when they sync. Not a trash bin: nothing can be restored.
create table public.sync_deletions (
  id          bigserial primary key,
  table_name  text not null,
  row_id      text not null,
  visible_to  uuid[] not null,
  deleted_at  timestamptz not null default now()
);
create index sync_deletions_visible on public.sync_deletions using gin (visible_to);

-- ---------------------------------------------------------------------
-- Access helpers (security definer so policies can look across tables)
-- ---------------------------------------------------------------------

create function private.can_access_folder(fid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  with recursive chain(id, parent_folder_id, depth) as (
    select f.id, f.parent_folder_id, 0 from public.folders f where f.id = fid
    union all
    select f.id, f.parent_folder_id, c.depth + 1
    from public.folders f join chain c on f.id = c.parent_folder_id
    where c.depth < 64
  )
  select exists (
    select 1 from chain c
    join public.folder_members m on m.folder_id = c.id
    where m.user_id = auth.uid()
  );
$$;

create function private.can_access_note(nid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select private.can_access_folder(n.folder_id) from public.notes n where n.id = nid), false);
$$;

create function private.can_access_version(vid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select private.can_access_note(v.note_id) from public.note_versions v where v.id = vid), false);
$$;

create function private.can_access_entry(eid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select private.can_access_version(e.version_id) from public.entries e where e.id = eid), false);
$$;

create function private.folder_member_ids(fid uuid) returns uuid[]
language sql stable security definer set search_path = '' as $$
  with recursive chain(id, parent_folder_id, depth) as (
    select f.id, f.parent_folder_id, 0 from public.folders f where f.id = fid
    union all
    select f.id, f.parent_folder_id, c.depth + 1
    from public.folders f join chain c on f.id = c.parent_folder_id
    where c.depth < 64
  )
  select coalesce(array_agg(distinct m.user_id), '{}')
  from chain c join public.folder_members m on m.folder_id = c.id;
$$;

-- ---------------------------------------------------------------------
-- Naming rules (mirrors src/shared/naming.ts — keep the two in step)
-- ---------------------------------------------------------------------

create function private.name_problem(n text) returns text
language sql immutable set search_path = '' as $$
  select case
    when n is null or btrim(n) = '' then 'Name can''t be empty'
    when n <> btrim(n) then 'Name can''t start or end with a space'
    when length(n) > 80 then 'Name is too long (80 characters max)'
    when position(E'\n' in n) > 0 then 'Name can''t contain line breaks'
    when lower(n) in ('pin', 'unpin', 'undo', 'central') then format('"%s" is a reserved word', n)
    when strpos(n, ' *') > 0 or strpos(n, ' ~') > 0 or strpos(n, ' #') > 0
      then 'Name can''t contain " *", " ~" or " #"'
    when left(n, 1) in ('#', '*', '~', '@', '+') then 'Name can''t start with # * ~ @ or +'
  end;
$$;

create function private.check_folder_name(owner uuid, fid uuid, n text) returns void
language plpgsql security definer set search_path = '' as $$
declare problem text;
begin
  perform pg_advisory_xact_lock(hashtext('names:' || owner::text));
  problem := private.name_problem(n);
  if problem is not null then
    raise exception 'NAMING: %', problem using errcode = 'P0001';
  end if;
  if exists (select 1 from public.folders f
             where f.owner_id = owner and f.id <> fid and lower(f.name) = lower(n)) then
    raise exception 'NAMING: A folder named "%" already exists', n using errcode = 'P0001';
  end if;
  if exists (select 1 from public.notes nt join public.folders f on f.id = nt.folder_id
             where f.owner_id = owner and nt.title is not null and lower(nt.title) = lower(n)) then
    raise exception 'NAMING: "%" is already a note title; folder names can''t match note titles', n
      using errcode = 'P0001';
  end if;
end $$;

create function private.check_note_title(fid uuid, nid uuid, t text) returns void
language plpgsql security definer set search_path = '' as $$
declare problem text; owner uuid;
begin
  select f.owner_id into owner from public.folders f where f.id = fid;
  if owner is null then
    raise exception 'NAMING: That folder no longer exists' using errcode = 'P0001';
  end if;
  perform pg_advisory_xact_lock(hashtext('names:' || owner::text));
  problem := private.name_problem(t);
  if problem is not null then
    raise exception 'NAMING: %', problem using errcode = 'P0001';
  end if;
  if exists (select 1 from public.notes nt
             where nt.folder_id = fid and nt.id <> nid and nt.title is not null
               and lower(nt.title) = lower(t)) then
    raise exception 'NAMING: A note titled "%" already exists in this folder', t using errcode = 'P0001';
  end if;
  if exists (select 1 from public.folders f where f.owner_id = owner and lower(f.name) = lower(t)) then
    raise exception 'NAMING: "%" is a folder name; note titles can''t match folder names', t
      using errcode = 'P0001';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Trigger functions
-- ---------------------------------------------------------------------

create function private.touch() returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create function private.folders_before_insert() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.is_main and current_user = 'authenticated' then
    raise exception 'The main folder is created automatically' using errcode = 'P0001';
  end if;
  perform private.check_folder_name(new.owner_id, new.id, new.name);
  return new;
end $$;

create function private.folders_before_update() returns trigger
language plpgsql set search_path = '' as $$
declare cur uuid; depth int := 0;
begin
  if new.owner_id <> old.owner_id or new.is_main <> old.is_main or new.created_at <> old.created_at then
    raise exception 'That field can''t be changed' using errcode = 'P0001';
  end if;
  if old.is_main and (new.name <> old.name or new.parent_folder_id is distinct from old.parent_folder_id) then
    raise exception 'The main folder can''t be renamed or moved' using errcode = 'P0001';
  end if;
  if new.name <> old.name then
    perform private.check_folder_name(new.owner_id, new.id, new.name);
  end if;
  if new.parent_folder_id is distinct from old.parent_folder_id and new.parent_folder_id is not null then
    cur := new.parent_folder_id;
    while cur is not null and depth < 64 loop
      if cur = new.id then
        raise exception 'A folder can''t be moved into itself or one of its sub-folders' using errcode = 'P0001';
      end if;
      select f.parent_folder_id into cur from public.folders f where f.id = cur;
      depth := depth + 1;
    end loop;
  end if;
  return new;
end $$;

create function private.folders_before_delete() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- allowed only when the whole account is being removed (profile already gone)
  if old.is_main and exists (select 1 from public.profiles p where p.id = old.owner_id) then
    raise exception 'The main folder can''t be deleted' using errcode = 'P0001';
  end if;
  return old;
end $$;

create function private.folders_after_insert() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into public.folder_members (folder_id, user_id, role, can_invite)
  values (new.id, new.owner_id, 'owner', true)
  on conflict do nothing;
  return null;
end $$;

-- Runs at commit: every folder must end up with its central note.
create function private.ensure_central() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.folders f where f.id = new.id)
     and not exists (select 1 from public.notes n where n.folder_id = new.id and n.is_central) then
    insert into public.notes (folder_id, author_id, type, title, is_central)
    values (new.id, new.owner_id, 'chat', null, true);
  end if;
  return null;
end $$;

create function private.notes_before_write() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.is_central <> old.is_central or new.type <> old.type
       or new.author_id <> old.author_id or new.created_at <> old.created_at then
      raise exception 'That field can''t be changed' using errcode = 'P0001';
    end if;
    if old.is_central and new.folder_id <> old.folder_id then
      raise exception 'A central note can''t be moved' using errcode = 'P0001';
    end if;
  end if;
  if not new.is_central and (
       tg_op = 'INSERT'
       or new.title is distinct from old.title
       or new.folder_id <> old.folder_id) then
    perform private.check_note_title(new.folder_id, new.id, new.title);
  end if;
  return new;
end $$;

create function private.notes_before_delete() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- a central note only goes away together with its folder
  if old.is_central and exists (select 1 from public.folders f where f.id = old.folder_id) then
    raise exception 'The central note can''t be deleted' using errcode = 'P0001';
  end if;
  return old;
end $$;

-- Runs at commit: every chat note must end up with a version 1.
create function private.ensure_version() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.type = 'chat'
     and exists (select 1 from public.notes n where n.id = new.id)
     and not exists (select 1 from public.note_versions v where v.note_id = new.id) then
    insert into public.note_versions (note_id, version_number, is_current) values (new.id, 1, true);
  end if;
  return null;
end $$;

create function private.entries_before_update() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.author_id <> old.author_id or new.created_at <> old.created_at then
    raise exception 'That field can''t be changed' using errcode = 'P0001';
  end if;
  return new;
end $$;

create function private.log_deletion() returns trigger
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

create function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare uname text;
begin
  uname := lower(coalesce(new.raw_user_meta_data ->> 'username', ''));
  if uname !~ '^[a-z0-9_]{3,20}$' then
    raise exception 'Username must be 3 to 20 characters: letters, numbers or _';
  end if;
  insert into public.profiles (id, username, display_name)
  values (new.id, uname, coalesce(nullif(btrim(new.raw_user_meta_data ->> 'display_name'), ''), uname));
  insert into public.settings (user_id) values (new.id);
  insert into public.folders (owner_id, name, is_main) values (new.id, 'main', true);
  return new;
end $$;

-- ---------------------------------------------------------------------
-- Triggers (BEFORE triggers on one table fire in name order)
-- ---------------------------------------------------------------------

create trigger touch before insert or update on public.profiles       for each row execute function private.touch();
create trigger touch before insert or update on public.folders        for each row execute function private.touch();
create trigger touch before insert or update on public.folder_members for each row execute function private.touch();
create trigger touch before insert or update on public.notes          for each row execute function private.touch();
create trigger touch before insert or update on public.note_versions  for each row execute function private.touch();
create trigger touch before insert or update on public.entries        for each row execute function private.touch();
create trigger touch before insert or update on public.entry_items    for each row execute function private.touch();
create trigger touch before insert or update on public.settings       for each row execute function private.touch();

create trigger a_rules_insert before insert on public.folders for each row execute function private.folders_before_insert();
create trigger a_rules_update before update on public.folders for each row execute function private.folders_before_update();
create trigger a_protect before delete on public.folders for each row execute function private.folders_before_delete();
create trigger owner_member after insert on public.folders for each row execute function private.folders_after_insert();
create constraint trigger ensure_central after insert on public.folders
  deferrable initially deferred for each row execute function private.ensure_central();

create trigger a_rules before insert or update on public.notes for each row execute function private.notes_before_write();
create trigger a_protect before delete on public.notes for each row execute function private.notes_before_delete();
create constraint trigger ensure_version after insert on public.notes
  deferrable initially deferred for each row execute function private.ensure_version();

create trigger a_rules before update on public.entries for each row execute function private.entries_before_update();

create trigger z_log before delete on public.folders       for each row execute function private.log_deletion();
create trigger z_log before delete on public.notes         for each row execute function private.log_deletion();
create trigger z_log before delete on public.note_versions for each row execute function private.log_deletion();
create trigger z_log before delete on public.entries       for each row execute function private.log_deletion();
create trigger z_log before delete on public.entry_items   for each row execute function private.log_deletion();

create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();

-- ---------------------------------------------------------------------
-- Row-level security: on for every table
-- ---------------------------------------------------------------------

alter table public.profiles       enable row level security;
alter table public.folders        enable row level security;
alter table public.folder_members enable row level security;
alter table public.notes          enable row level security;
alter table public.note_versions  enable row level security;
alter table public.entries        enable row level security;
alter table public.entry_items    enable row level security;
alter table public.settings       enable row level security;
alter table public.sync_deletions enable row level security;

-- profiles: usernames are visible to signed-in users (needed to add friends)
create policy profiles_select on public.profiles for select to authenticated using (true);
create policy profiles_update on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- the owner check lets the new row pass the SELECT check that
-- INSERT ... ON CONFLICT applies before its owner membership row exists
create policy folders_select on public.folders for select to authenticated
  using (owner_id = (select auth.uid()) or private.can_access_folder(id));
create policy folders_insert on public.folders for insert to authenticated
  with check (owner_id = (select auth.uid())
              and (parent_folder_id is null or private.can_access_folder(parent_folder_id)));
create policy folders_update on public.folders for update to authenticated
  using (private.can_access_folder(id))
  with check (parent_folder_id is null or private.can_access_folder(parent_folder_id));
create policy folders_delete on public.folders for delete to authenticated
  using (private.can_access_folder(id));

-- membership rows are managed by the server in stage 1 (sharing arrives in stage 7)
create policy folder_members_select on public.folder_members for select to authenticated
  using (private.can_access_folder(folder_id));

create policy notes_select on public.notes for select to authenticated
  using (private.can_access_folder(folder_id));
create policy notes_insert on public.notes for insert to authenticated
  with check (author_id = (select auth.uid()) and private.can_access_folder(folder_id));
create policy notes_update on public.notes for update to authenticated
  using (private.can_access_folder(folder_id)) with check (private.can_access_folder(folder_id));
create policy notes_delete on public.notes for delete to authenticated
  using (private.can_access_folder(folder_id));

create policy versions_select on public.note_versions for select to authenticated
  using (private.can_access_note(note_id));
create policy versions_insert on public.note_versions for insert to authenticated
  with check (private.can_access_note(note_id));
create policy versions_update on public.note_versions for update to authenticated
  using (private.can_access_note(note_id)) with check (private.can_access_note(note_id));
create policy versions_delete on public.note_versions for delete to authenticated
  using (private.can_access_note(note_id));

create policy entries_select on public.entries for select to authenticated
  using (private.can_access_version(version_id));
create policy entries_insert on public.entries for insert to authenticated
  with check (author_id = (select auth.uid()) and private.can_access_version(version_id));
create policy entries_update on public.entries for update to authenticated
  using (private.can_access_version(version_id)) with check (private.can_access_version(version_id));
create policy entries_delete on public.entries for delete to authenticated
  using (private.can_access_version(version_id));

create policy items_select on public.entry_items for select to authenticated
  using (private.can_access_entry(entry_id));
create policy items_insert on public.entry_items for insert to authenticated
  with check (private.can_access_entry(entry_id));
create policy items_update on public.entry_items for update to authenticated
  using (private.can_access_entry(entry_id)) with check (private.can_access_entry(entry_id));
create policy items_delete on public.entry_items for delete to authenticated
  using (private.can_access_entry(entry_id));

create policy settings_all on public.settings for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create policy deletions_select on public.sync_deletions for select to authenticated
  using ((select auth.uid()) = any (visible_to));

-- Signed-in users reach tables only through the policies above. Granted
-- explicitly because newer Supabase projects may not expose new tables by default.
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
-- anon (signed-out) gets nothing from any table
revoke all on all tables in schema public from anon;

-- ---------------------------------------------------------------------
-- RPCs
-- ---------------------------------------------------------------------

-- Applies one chat message's changes in a single transaction. Runs as the
-- caller, so every row still goes through the policies above.
-- ops: [{ "t": table, "op": "insert"|"update"|"delete", "row": {...} | "id": uuid }]
create function public.apply_batch(ops jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  op jsonb; t text; keycol text; cols text; kind text;
  allowed constant text[] := array['folders','notes','note_versions','entries','entry_items','settings','profiles'];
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
        -- "do nothing" on a repeated id keeps a retried batch harmless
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

revoke all on function public.apply_batch(jsonb) from public, anon;
grant execute on function public.apply_batch(jsonb) to authenticated;

create function public.username_available(u text) returns boolean
language sql stable security definer set search_path = '' as $$
  select lower(u) ~ '^[a-z0-9_]{3,20}$'
     and not exists (select 1 from public.profiles p where lower(p.username) = lower(u));
$$;
grant execute on function public.username_available(text) to anon, authenticated;
