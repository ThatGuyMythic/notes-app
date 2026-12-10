-- Edit history and "someone deleted your message" notices (owner's request, stage 7).
--
-- Every time a bubble's text changes, the text it had before is kept in
-- entry_edits, so anyone who can see the bubble can see every version ("See edits").
-- Edits no longer make a second bubble when two people clash: the last edit is
-- shown and the others are in the history.
-- When someone deletes a message you wrote, you get a notice saying who did it
-- (not which message). It shows in the app; it isn't pushed to your phone.

alter table public.entries add column edited_by uuid references public.profiles(id) on delete set null;

create table public.entry_edits (
  id          uuid primary key default gen_random_uuid(),
  entry_id    uuid not null references public.entries(id) on delete cascade,
  -- the text as it was, who wrote that text and when
  body        text not null,
  written_by  uuid references public.profiles(id) on delete set null,
  written_at  timestamptz not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index entry_edits_entry on public.entry_edits (entry_id);
create index entry_edits_updated on public.entry_edits (updated_at);
alter table public.entry_edits enable row level security;
create policy entry_edits_select on public.entry_edits for select to authenticated using (private.can_access_entry(entry_id));
revoke all on public.entry_edits from anon, authenticated;
grant select on public.entry_edits to authenticated;

create function private.keep_entry_history() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.body is distinct from old.body and coalesce(current_setting('app.copying', true), '') <> 'on' then
    insert into public.entry_edits (entry_id, body, written_by, written_at)
    values (old.id, old.body, coalesce(old.edited_by, old.author_id), coalesce(old.edited_at, old.created_at));
    new.edited_by := coalesce(auth.uid(), new.edited_by);
  elsif new.edited_by is distinct from old.edited_by then
    new.edited_by := old.edited_by; -- set only here
  end if;
  return new;
end $$;
create trigger c_history before update on public.entries for each row execute function private.keep_entry_history();

-- edited_by can't be made up on a new bubble either
create function private.entries_no_edited_by() returns trigger
language plpgsql set search_path = '' as $$
begin
  if coalesce(current_setting('app.copying', true), '') <> 'on' then new.edited_by := null; end if;
  return new;
end $$;
create trigger c_history_new before insert on public.entries for each row execute function private.entries_no_edited_by();

-- someone else deleted your message: one notice per person, counting up until you've seen it
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('reminder', 'invite', 'friend', 'system', 'deleted'));

create function private.notice_deleted() returns trigger
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); n int; who text;
begin
  if me is null or me = old.author_id or coalesce(current_setting('app.copying', true), '') = 'on' then
    return old;
  end if;
  if not exists (select 1 from public.profiles p where p.id = old.author_id) then return old; end if;
  who := coalesce(private.display_of(me), 'Someone');
  select case when x.read_at is null then coalesce((x.route ->> 'n')::int, 1) + 1 else 1 end into n
  from public.notifications x where x.user_id = old.author_id and x.ref_key = 'deleted:' || me;
  n := coalesce(n, 1);
  insert into public.notifications (user_id, kind, title, body, route, ref_key, pushed_at)
  values (old.author_id, 'deleted',
          case when n = 1 then who || ' deleted your message' else who || ' deleted ' || n || ' of your messages' end,
          '', jsonb_build_object('name', 'home', 'n', n), 'deleted:' || me, now())
  on conflict (user_id, ref_key) do update
    set title = excluded.title, route = excluded.route, created_at = now(), read_at = null, pushed_at = now();
  return old;
end $$;
create trigger z_notice after delete on public.entries for each row execute function private.notice_deleted();

-- apply_batch: no more "keep both" on clashing edits (the history keeps them)
create or replace function public.apply_batch(ops jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  op jsonb; t text; keycol text; cols text; kind text; n int; visible boolean;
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
      get diagnostics n = row_count;
      if n = 0 then
        -- gone already is fine; still there means this person may not delete it
        execute format('select exists (select 1 from public.%I where %I = $1)', t, keycol) into visible using (op ->> 'id')::uuid;
        if visible then raise exception 'You can''t delete things in this folder' using errcode = '42501'; end if;
      end if;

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
        get diagnostics n = row_count;
        if n = 0 then
          execute format('select exists (select 1 from public.%I where %I = $1)', t, keycol) into visible using (op -> 'row' ->> keycol)::uuid;
          if visible then raise exception 'You can''t change that here' using errcode = '42501'; end if;
        end if;
      end if;
    else
      raise exception 'BAD_OP: unknown op %', kind using errcode = '22023';
    end if;
  end loop;
end $$;
