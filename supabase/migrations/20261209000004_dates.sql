-- Stage 5: dates on notes (calendar and reminders).
-- A date belongs to a bubble (the message that set it) and so to that bubble's
-- note version; deleting the bubble or the version deletes its dates.

create table public.note_dates (
  id               uuid primary key default gen_random_uuid(),
  version_id       uuid not null references public.note_versions(id) on delete cascade,
  entry_id         uuid references public.entries(id) on delete cascade,
  start_date       date not null,
  end_date         date,
  start_time       time,
  end_time         time,
  repeats_yearly   boolean not null default false,
  reminder         boolean not null default false,
  -- minutes before; null = the person's default
  reminder_offset  integer check (reminder_offset is null or reminder_offset between 0 and 525600),
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint end_after_start check (end_date is null or end_date >= start_date)
);
create index note_dates_version on public.note_dates (version_id);
create index note_dates_entry on public.note_dates (entry_id);
create index note_dates_updated on public.note_dates (updated_at);
create index note_dates_reminders on public.note_dates (start_date) where reminder;

-- the bubble must be in the same version
create function private.note_dates_check() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.entry_id is not null and not exists (
    select 1 from public.entries e where e.id = new.entry_id and e.version_id = new.version_id
  ) then
    raise exception 'A date must belong to a bubble in the same version' using errcode = '23514';
  end if;
  return new;
end $$;

create trigger touch before insert or update on public.note_dates for each row execute function private.touch();
create trigger a_rules before insert or update on public.note_dates for each row execute function private.note_dates_check();
create trigger z_log before delete on public.note_dates for each row execute function private.log_deletion();

alter table public.note_dates enable row level security;
create policy dates_select on public.note_dates for select to authenticated
  using (private.can_access_version(version_id));
create policy dates_insert on public.note_dates for insert to authenticated
  with check (private.can_access_version(version_id));
create policy dates_update on public.note_dates for update to authenticated
  using (private.can_access_version(version_id)) with check (private.can_access_version(version_id));
create policy dates_delete on public.note_dates for delete to authenticated
  using (private.can_access_version(version_id));
grant select, insert, update, delete on public.note_dates to authenticated;
revoke all on public.note_dates from anon;

-- deletions of dates reach other devices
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


-- apply_batch can now write dates
create or replace function public.apply_batch(ops jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  op jsonb; t text; keycol text; cols text; kind text;
  allowed constant text[] := array['folders','notes','note_versions','entries','entry_items','settings','profiles','media','note_dates'];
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

