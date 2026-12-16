-- Photos and videos in locked notes: their files (the original and the display copies) are
-- encrypted on the device before upload, like the text. A sealed item can't be unsealed, its
-- caption arrives sealed, and it has no little preview picture (that would show what it is).

alter table public.media add column sealed boolean not null default false;

create or replace function private.media_lock_rules() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and old.sealed and not new.sealed then
    raise exception 'LOCK: A locked photo stays locked' using errcode = 'P0001';
  end if;
  if not new.sealed and (
    (new.note_id is not null and private.note_is_locked(new.note_id))
    or exists (select 1 from public.entries e where e.id = new.entry_id and private.version_is_locked(e.version_id))
  ) then
    raise exception 'LOCK: This note is locked' using errcode = 'P0001';
  end if;
  if new.sealed and (not private.is_sealed(new.caption) or new.placeholder is not null) then
    raise exception 'LOCK: This photo is locked' using errcode = 'P0001';
  end if;
  return new;
end $$;
drop trigger b_lock on public.media;
create trigger b_lock before insert or update on public.media for each row execute function private.media_lock_rules();

-- Locking a note: only photos and videos that aren't sealed yet stand in the way.
create or replace function private.notes_no_media_lock() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.locked and not old.locked and (
    exists (select 1 from public.media m where m.note_id = new.id and not m.sealed)
    or exists (select 1 from public.media m join public.entries e on e.id = m.entry_id
               join public.note_versions v on v.id = e.version_id where v.note_id = new.id and not m.sealed)
  ) then
    raise exception 'LOCK: Notes with photos or videos added before locking can''t be locked yet' using errcode = 'P0001';
  end if;
  return new;
end $$;
