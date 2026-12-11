-- When someone posts in a shared folder, everyone else in it is told (and pushed):
-- "Sam in Trip" with the message. At most one per folder per person every 10 minutes,
-- so a burst of messages is one buzz. Someone who switched "Messages" off in Settings
-- gets none.

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('reminder', 'invite', 'friend', 'system', 'deleted', 'message'));

create function private.notice_message() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v record; who text; snippet text; bucket text; uid uuid; route jsonb; title text;
begin
  if coalesce(current_setting('app.copying', true), '') = 'on' then return new; end if;
  select n.id as note_id, n.title as note_title, n.is_central, f.id as folder_id, f.name as folder_name
    into v
  from public.note_versions nv
  join public.notes n on n.id = nv.note_id
  join public.folders f on f.id = n.folder_id
  where nv.id = new.version_id;
  if not found then return new; end if;
  -- a folder only you are in: nobody to tell
  if cardinality(private.folder_member_ids(v.folder_id)) < 2 then return new; end if;

  who := coalesce(private.display_of(new.author_id), 'Someone');
  snippet := btrim(regexp_replace(coalesce(new.body, ''), '⟦[fnd]:[^|⟧]+\|([^⟧]*)⟧', '\1', 'g'));
  if snippet = '' then
    snippet := case new.type when 'media' then 'Sent a photo or video' when 'checklist' then 'Added a checklist' when 'link' then 'Shared a link' else 'Sent something' end;
  end if;
  if length(snippet) > 120 then snippet := left(snippet, 117) || '…'; end if;
  bucket := to_char(date_trunc('hour', now()) + make_interval(mins => (extract(minute from now())::int / 10) * 10), 'YYYYMMDDHH24MI');
  route := case when v.is_central
                then jsonb_build_object('name', 'folder', 'id', v.folder_id, 'mode', 'chat')
                else jsonb_build_object('name', 'note', 'id', v.note_id) end;
  title := who || ' in ' || case when v.is_central then v.folder_name else coalesce(v.note_title, v.folder_name) end;

  foreach uid in array private.folder_member_ids(v.folder_id) loop
    continue when uid = new.author_id;
    continue when exists (
      select 1 from public.settings s
      where s.user_id = uid and (s.prefs #>> '{notify,types,message}') = 'false'
    );
    insert into public.notifications (user_id, kind, title, body, route, ref_key)
    values (uid, 'message', title, snippet, route, 'msg:' || v.folder_id || ':' || bucket)
    on conflict (user_id, ref_key) do nothing;
  end loop;
  return new;
end $$;

create trigger z_notice_message after insert on public.entries
  for each row execute function private.notice_message();
