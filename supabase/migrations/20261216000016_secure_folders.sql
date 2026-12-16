-- Secure folders and notes.
--
-- A locked note's contents are encrypted on the device before they're saved: message text,
-- checklist items, captions and whiteboard drawings arrive here only as "kitt1:…" text.
-- Names stay readable (like a locked note's title elsewhere) so the lists still make sense.
--
-- The key that opens them is kept in a "vault": a random key, wrapped (encrypted) by a key
-- made from the PIN together with a second half that this server holds and only hands back
-- after a correct PIN check. That way wrong PIN tries can be limited here: after a few, the
-- vault waits longer and longer before taking another. A one-time recovery code wraps the same
-- key a second way, for when the PIN is forgotten.
--
-- The server never sees the PIN, the key, or anything inside a locked item.

create extension if not exists pgcrypto with schema extensions;

alter table public.notes add column locked boolean not null default false;
alter table public.folders add column locked boolean not null default false;

-- What anyone signed in may read about their own vault (it's useless without the PIN)
create table public.vaults (
  user_id               uuid primary key references public.profiles(id) on delete cascade,
  salt                  text not null,
  wrapped_key           text not null,
  recovery_salt         text not null,
  wrapped_key_recovery  text not null,
  created_at            timestamptz not null default now(),
  updated_at            timestamptz not null default now()
);
alter table public.vaults enable row level security;
create policy vaults_select on public.vaults for select to authenticated using (user_id = auth.uid());
revoke all on public.vaults from anon, authenticated;
grant select on public.vaults to authenticated;
create trigger touch before update on public.vaults for each row execute function private.touch();

-- What only the server sees: proofs of the PIN and recovery code, the second half, and tries
create table private.vault_secrets (
  user_id        uuid primary key references public.vaults(user_id) on delete cascade,
  pin_proof      bytea not null,
  recovery_proof bytea not null,
  server_half    text not null,
  failed         int not null default 0,
  wait_until     timestamptz
);
revoke all on private.vault_secrets from anon, authenticated;

-- Free tries, then waits that grow: 30 s, 1 min, 5 min, 15 min, 1 h, 4 h, then a day each time.
create function private.vault_wait(failed int) returns interval
language sql immutable set search_path = '' as $$
  select case
    when failed < 5 then interval '0'
    when failed = 5 then interval '30 seconds'
    when failed = 6 then interval '1 minute'
    when failed = 7 then interval '5 minutes'
    when failed = 8 then interval '15 minutes'
    when failed = 9 then interval '1 hour'
    when failed = 10 then interval '4 hours'
    else interval '24 hours'
  end;
$$;

create function private.vault_check_bad(t text) returns void
language plpgsql immutable set search_path = '' as $$
begin
  if t is null or length(t) < 16 or length(t) > 4000 then
    raise exception 'VAULT: Bad vault data' using errcode = '22023';
  end if;
end $$;

-- Whether I have a vault, and how long until the next try is allowed.
create function public.vault_status() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'exists', s.user_id is not null,
    'failed', coalesce(s.failed, 0),
    'wait_seconds', greatest(0, ceil(extract(epoch from (s.wait_until - now()))))::int
  )
  from (select 1) one
  left join private.vault_secrets s on s.user_id = auth.uid();
$$;

-- Making the vault (once). The device made the key, both halves and the recovery code.
create function public.vault_create(
  p_salt text, p_pin_proof text, p_server_half text, p_wrapped_key text,
  p_recovery_salt text, p_recovery_proof text, p_wrapped_key_recovery text
) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '42501'; end if;
  perform private.vault_check_bad(p_salt); perform private.vault_check_bad(p_pin_proof);
  perform private.vault_check_bad(p_server_half); perform private.vault_check_bad(p_wrapped_key);
  perform private.vault_check_bad(p_recovery_salt); perform private.vault_check_bad(p_recovery_proof);
  perform private.vault_check_bad(p_wrapped_key_recovery);
  if exists (select 1 from public.vaults v where v.user_id = auth.uid()) then
    raise exception 'VAULT: You already have a PIN' using errcode = 'P0001';
  end if;
  insert into public.vaults (user_id, salt, wrapped_key, recovery_salt, wrapped_key_recovery)
  values (auth.uid(), p_salt, p_wrapped_key, p_recovery_salt, p_wrapped_key_recovery);
  insert into private.vault_secrets (user_id, pin_proof, recovery_proof, server_half)
  values (auth.uid(), extensions.digest(p_pin_proof, 'sha256'), extensions.digest(p_recovery_proof, 'sha256'), p_server_half);
end $$;

-- One try (PIN or recovery code). Returns the outcome rather than raising, so a wrong try is
-- counted (raising would undo the count).
create function private.vault_try(proof text, which text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare s private.vault_secrets; ok boolean;
begin
  if auth.uid() is null then raise exception 'Not signed in' using errcode = '42501'; end if;
  select * into s from private.vault_secrets where user_id = auth.uid() for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'No PIN has been set');
  end if;
  if s.wait_until is not null and s.wait_until > now() then
    return jsonb_build_object('ok', false, 'wait_seconds', ceil(extract(epoch from (s.wait_until - now())))::int);
  end if;
  ok := extensions.digest(coalesce(proof, ''), 'sha256') = case which when 'pin' then s.pin_proof else s.recovery_proof end;
  if not ok then
    update private.vault_secrets
      set failed = s.failed + 1,
          wait_until = case when private.vault_wait(s.failed + 1) > interval '0' then now() + private.vault_wait(s.failed + 1) end
      where user_id = auth.uid();
    return jsonb_build_object(
      'ok', false,
      'tries_left', greatest(0, 4 - s.failed),
      'wait_seconds', ceil(extract(epoch from private.vault_wait(s.failed + 1)))::int
    );
  end if;
  update private.vault_secrets set failed = 0, wait_until = null where user_id = auth.uid();
  return jsonb_build_object('ok', true, 'server_half', s.server_half);
end $$;

-- Unlock with the PIN: on success, the server's half of the key.
create function public.vault_unlock(p_pin_proof text) returns jsonb
language sql security definer set search_path = '' as $$
  select private.vault_try(p_pin_proof, 'pin');
$$;

-- A new PIN, proven by the current PIN or by the recovery code. With the recovery code the
-- code is used up, so a new one comes with it.
create function public.vault_change_pin(
  p_proof text, p_with text,
  p_salt text, p_pin_proof text, p_server_half text, p_wrapped_key text,
  p_recovery_salt text default null, p_recovery_proof text default null, p_wrapped_key_recovery text default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare r jsonb;
begin
  if p_with not in ('pin', 'recovery') then raise exception 'BAD_OP: with' using errcode = '22023'; end if;
  perform private.vault_check_bad(p_salt); perform private.vault_check_bad(p_pin_proof);
  perform private.vault_check_bad(p_server_half); perform private.vault_check_bad(p_wrapped_key);
  if p_with = 'recovery' then
    perform private.vault_check_bad(p_recovery_salt); perform private.vault_check_bad(p_recovery_proof);
    perform private.vault_check_bad(p_wrapped_key_recovery);
  end if;
  r := private.vault_try(p_proof, p_with);
  if not (r ->> 'ok')::boolean then return r; end if;
  update public.vaults set salt = p_salt, wrapped_key = p_wrapped_key,
    recovery_salt = coalesce(p_recovery_salt, recovery_salt),
    wrapped_key_recovery = coalesce(p_wrapped_key_recovery, wrapped_key_recovery)
  where user_id = auth.uid();
  update private.vault_secrets set pin_proof = extensions.digest(p_pin_proof, 'sha256'), server_half = p_server_half,
    recovery_proof = coalesce(extensions.digest(p_recovery_proof, 'sha256'), recovery_proof)
  where user_id = auth.uid();
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.vault_status(), public.vault_create(text, text, text, text, text, text, text),
  public.vault_unlock(text), public.vault_change_pin(text, text, text, text, text, text, text, text, text) from public, anon;
grant execute on function public.vault_status(), public.vault_create(text, text, text, text, text, text, text),
  public.vault_unlock(text), public.vault_change_pin(text, text, text, text, text, text, text, text, text) to authenticated;
revoke all on function private.vault_try(text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------
-- Rules for locked things
-- ---------------------------------------------------------------------

create function private.is_sealed(t text) returns boolean
language sql immutable set search_path = '' as $$
  select t is null or t = '' or t like 'kitt1:%';
$$;

create function private.note_is_locked(nid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select n.locked from public.notes n where n.id = nid), false);
$$;

create function private.version_is_locked(vid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select n.locked from public.note_versions v join public.notes n on n.id = v.note_id where v.id = vid), false);
$$;

-- Folders: only my own, not shared, not the main folder. Inside a locked folder, everything
-- is locked (its notes and its folders); a folder can't be shared while locked.
create function private.folders_lock_rules() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.locked and (new.is_shared or new.is_main) then
    raise exception 'LOCK: % can''t be locked', case when new.is_main then 'The main folder' else 'A shared folder' end
      using errcode = 'P0001';
  end if;
  if new.parent_folder_id is not null and not new.locked
     and exists (select 1 from public.folders p where p.id = new.parent_folder_id and p.locked) then
    if tg_op = 'INSERT' or new.parent_folder_id is distinct from old.parent_folder_id then
      new.locked := true; -- made in (or moved into) a locked folder: locked too
    else
      raise exception 'LOCK: Folders inside a locked folder are locked too' using errcode = 'P0001';
    end if;
  end if;
  if new.locked and (tg_op = 'INSERT' or not old.locked) then
    if exists (select 1 from public.notes n where n.folder_id = new.id and not n.locked)
       or exists (select 1 from public.folders c where c.parent_folder_id = new.id and not c.locked) then
      raise exception 'LOCK: Lock everything inside the folder first' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;
create trigger b_lock before insert or update on public.folders for each row execute function private.folders_lock_rules();

create function private.notes_lock_rules() returns trigger
language plpgsql security definer set search_path = '' as $$
declare f public.folders;
begin
  select * into f from public.folders where id = new.folder_id;
  if new.locked and f.is_shared then
    raise exception 'LOCK: Notes in a shared folder can''t be locked' using errcode = 'P0001';
  end if;
  if f.locked and not new.locked then
    if tg_op = 'INSERT' then
      new.locked := true; -- a new note in a locked folder (its central note too): locked
    else
      raise exception 'LOCK: Notes in a locked folder are locked' using errcode = 'P0001';
    end if;
  end if;
  if tg_op = 'UPDATE' and new.locked and not old.locked then
    -- its messages must be sealed before it's locked
    if exists (
      select 1 from public.note_versions v join public.entries e on e.version_id = v.id
      where v.note_id = new.id and not private.is_sealed(e.body)
    ) or exists (
      select 1 from public.note_versions v join public.entries e on e.version_id = v.id
      join public.entry_items i on i.entry_id = e.id
      where v.note_id = new.id and not private.is_sealed(i.text)
    ) then
      raise exception 'LOCK: Seal the messages first' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;
create trigger b_lock before insert or update on public.notes for each row execute function private.notes_lock_rules();

-- Text in a locked note must arrive sealed (and open text in an open one).
create function private.entries_lock_rules() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if private.version_is_locked(new.version_id) and not private.is_sealed(new.body) then
    raise exception 'LOCK: This note is locked' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger b_lock before insert or update on public.entries for each row execute function private.entries_lock_rules();

create function private.entry_items_lock_rules() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.entries e where e.id = new.entry_id and private.version_is_locked(e.version_id))
     and not private.is_sealed(new.text) then
    raise exception 'LOCK: This note is locked' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger b_lock before insert or update on public.entry_items for each row execute function private.entry_items_lock_rules();

-- Photos and videos can't go into locked notes yet (their files aren't encrypted yet).
create function private.media_lock_rules() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (new.note_id is not null and private.note_is_locked(new.note_id))
     or exists (select 1 from public.entries e where e.id = new.entry_id and private.version_is_locked(e.version_id)) then
    raise exception 'LOCK: Photos and videos can''t be added to a locked note yet' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger b_lock before insert on public.media for each row execute function private.media_lock_rules();

create function private.whiteboards_lock_rules() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if private.note_is_locked(new.note_id) then
    if not (new.scene_json ? 'sealed' and private.is_sealed(new.scene_json ->> 'sealed'))
       or new.search_text <> '' or not private.is_sealed(new.preview_image) then
      raise exception 'LOCK: This whiteboard is locked' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;
create trigger b_lock before insert or update on public.whiteboards for each row execute function private.whiteboards_lock_rules();

-- A note can't be locked while it has photos or videos (for now), and the edit history of a
-- message is wiped when it's sealed or opened (the old text would otherwise stay readable).
create or replace function private.keep_entry_history() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.body is distinct from old.body and private.is_sealed(new.body) <> private.is_sealed(old.body)
     and new.body <> '' and old.body <> '' then
    delete from public.entry_edits where entry_id = old.id;
    return new;
  end if;
  if new.body is distinct from old.body and coalesce(current_setting('app.copying', true), '') <> 'on' then
    insert into public.entry_edits (entry_id, body, written_by, written_at)
    values (old.id, old.body, coalesce(old.edited_by, old.author_id), coalesce(old.edited_at, old.created_at));
    new.edited_by := coalesce(auth.uid(), new.edited_by);
  elsif new.edited_by is distinct from old.edited_by then
    new.edited_by := old.edited_by; -- set only here
  end if;
  return new;
end $$;

create function private.notes_no_media_lock() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.locked and not old.locked and (
    exists (select 1 from public.media m where m.note_id = new.id)
    or exists (select 1 from public.media m join public.entries e on e.id = m.entry_id
               join public.note_versions v on v.id = e.version_id where v.note_id = new.id)
  ) then
    raise exception 'LOCK: Notes with photos or videos can''t be locked yet' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger b_lock_media before update on public.notes for each row execute function private.notes_no_media_lock();

-- Sharing a locked folder isn't allowed (it would hand out text nobody else can open).
create function private.members_lock_rules() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.role <> 'owner' and exists (select 1 from public.folders f where f.id = new.folder_id and f.locked) then
    raise exception 'LOCK: A locked folder can''t be shared' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger b_lock before insert on public.folder_members for each row execute function private.members_lock_rules();


-- Reminders from locked notes don't show their (sealed) text.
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
         -- a locked note's text is sealed: the reminder says only that it's from a locked note
         case when n.locked then '🔒 Locked note' else e.body end,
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
