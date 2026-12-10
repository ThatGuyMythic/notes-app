-- Stage 7: friends and shared folders.
--
-- Access is still "member of the folder or one of its parents" (folder_members);
-- this adds friends, invites, per-member permission toggles, per-person folder
-- names, edit locks, leaving (both sides keep a copy) and the notifications for them.
-- Everything that changes membership goes through the functions below; people
-- can't write folder_members, friendships or folder_invites directly.

-- ---------------------------------------------------------------------
-- Settings and helpers
-- ---------------------------------------------------------------------

-- Members per shared folder (one adjustable setting).
insert into public.app_status (key, value) values ('max_members', '{"n": 20}') on conflict (key) do nothing;
create function private.max_members() returns int
language sql stable security definer set search_path = '' as $$
  select coalesce((select (value ->> 'n')::int from public.app_status where key = 'max_members'), 20);
$$;

-- Folders in the subtree under fid (fid included), with their depth.
create function private.subtree(fid uuid) returns table (id uuid, depth int)
language sql stable security definer set search_path = '' as $$
  with recursive tree(id, depth) as (
    select fid, 0
    union all
    select f.id, t.depth + 1 from public.folders f join tree t on f.parent_folder_id = t.id where t.depth < 64
  )
  select id, depth from tree;
$$;

-- A shared folder is one where someone besides the owner can get in.
create function private.is_shared_folder(fid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select cardinality(private.folder_member_ids(fid)) > 1;
$$;

-- What the signed-in person may do in a folder: the nearest membership row up the
-- chain decides; an owner (role 'owner') may do everything.
create function private.perm(fid uuid, what text) returns boolean
language sql stable security definer set search_path = '' as $$
  with recursive chain(id, parent_folder_id, depth) as (
    select f.id, f.parent_folder_id, 0 from public.folders f where f.id = fid
    union all
    select f.id, f.parent_folder_id, c.depth + 1
    from public.folders f join chain c on f.id = c.parent_folder_id
    where c.depth < 64
  )
  select coalesce((
    select m.role = 'owner' or case what
             when 'add' then m.can_add
             when 'edit' then m.can_edit
             when 'delete' then m.can_delete
             when 'invite' then m.can_invite
             else false end
    from chain c join public.folder_members m on m.folder_id = c.id and m.user_id = auth.uid()
    order by c.depth
    limit 1
  ), false);
$$;

create function private.perm_note(nid uuid, what text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select private.perm(n.folder_id, what) from public.notes n where n.id = nid), false);
$$;
create function private.perm_version(vid uuid, what text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select private.perm_note(v.note_id, what) from public.note_versions v where v.id = vid), false);
$$;
create function private.perm_entry(eid uuid, what text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select private.perm_version(e.version_id, what) from public.entries e where e.id = eid), false);
$$;
create function private.perm_media(eid uuid, nid uuid, what text) returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when eid is not null then private.perm_entry(eid, what)
    when nid is not null then private.perm_note(nid, what)
    else false
  end;
$$;

-- A folder other people joined directly (the top of a share). Only its owner
-- renames, moves or deletes it; members rename it for themselves and leave.
create function private.is_share_root(fid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.folder_members m join public.folders f on f.id = m.folder_id
    where m.folder_id = fid and m.user_id <> f.owner_id
  );
$$;

-- ---------------------------------------------------------------------
-- Friends
-- ---------------------------------------------------------------------

create table public.friendships (
  id          uuid primary key default gen_random_uuid(),
  requester   uuid not null references public.profiles(id) on delete cascade,
  addressee   uuid not null references public.profiles(id) on delete cascade,
  status      text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint not_self check (requester <> addressee)
);
create unique index friendships_pair on public.friendships (least(requester, addressee), greatest(requester, addressee));
create index friendships_addressee on public.friendships (addressee);
create trigger touch before insert or update on public.friendships for each row execute function private.touch();
alter table public.friendships enable row level security;
create policy friendships_select on public.friendships for select to authenticated
  using (requester = (select auth.uid()) or addressee = (select auth.uid()));
revoke all on public.friendships from anon, authenticated;
grant select on public.friendships to authenticated;

create function private.are_friends(a uuid, b uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.friendships f
    where f.status = 'accepted'
      and least(f.requester, f.addressee) = least(a, b) and greatest(f.requester, f.addressee) = greatest(a, b)
  );
$$;

-- Someone's name, for notifications.
create function private.display_of(uid uuid) returns text
language sql stable security definer set search_path = '' as $$
  select coalesce(nullif(p.display_name, ''), p.username) from public.profiles p where p.id = uid;
$$;

create function private.notify(uid uuid, kind text, title text, body text, route jsonb, ref text) returns void
language sql security definer set search_path = '' as $$
  insert into public.notifications (user_id, kind, title, body, route, ref_key)
  values (uid, kind, title, body, route, ref)
  on conflict (user_id, ref_key) do update
    set title = excluded.title, body = excluded.body, route = excluded.route,
        created_at = now(), read_at = null, pushed_at = null;
$$;

create function public.send_friend_request(p_username text) returns text
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); them uuid; f public.friendships;
begin
  if me is null then raise exception 'Not signed in' using errcode = '42501'; end if;
  select p.id into them from public.profiles p where lower(p.username) = lower(btrim(p_username, ' @'));
  if them is null then return 'No one has that username.'; end if;
  if them = me then return 'That''s you.'; end if;
  select * into f from public.friendships x
  where least(x.requester, x.addressee) = least(me, them) and greatest(x.requester, x.addressee) = greatest(me, them);
  if found then
    if f.status = 'accepted' then return 'You''re already friends.'; end if;
    if f.requester = me then return 'Request already sent.'; end if;
    -- they asked first: this accepts
    update public.friendships set status = 'accepted' where id = f.id;
    perform private.notify(them, 'friend', 'Friend request accepted', private.display_of(me) || ' is now your friend.', '{"name":"friends"}', 'friend:' || f.id);
    return 'You''re now friends.';
  end if;
  insert into public.friendships (requester, addressee) values (me, them) returning * into f;
  perform private.notify(them, 'friend', 'Friend request', private.display_of(me) || ' wants to be friends.', '{"name":"friends"}', 'friend:' || f.id);
  return 'Request sent.';
end $$;

create function public.respond_friend_request(p_id uuid, p_accept boolean) returns void
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); f public.friendships;
begin
  select * into f from public.friendships x where x.id = p_id and x.addressee = me and x.status = 'pending';
  if not found then raise exception 'That request is gone' using errcode = 'P0001'; end if;
  if p_accept then
    update public.friendships set status = 'accepted' where id = p_id;
    perform private.notify(f.requester, 'friend', 'Friend request accepted', private.display_of(me) || ' is now your friend.', '{"name":"friends"}', 'friend:' || p_id);
  else
    delete from public.friendships where id = p_id;
  end if;
  delete from public.notifications n where n.user_id = me and n.ref_key = 'friend:' || p_id;
end $$;

-- Unfriend, or cancel a request I sent. Shared folders are not affected.
create function public.remove_friend(p_user uuid) returns void
language sql security definer set search_path = '' as $$
  delete from public.friendships f
  where least(f.requester, f.addressee) = least(auth.uid(), p_user)
    and greatest(f.requester, f.addressee) = greatest(auth.uid(), p_user);
$$;

create function public.my_friends()
returns table (friendship_id uuid, user_id uuid, username text, display_name text, avatar text, status text, incoming boolean, since timestamptz)
language sql stable security definer set search_path = '' as $$
  select f.id, p.id, p.username, p.display_name, p.avatar, f.status, f.addressee = auth.uid(), f.updated_at
  from public.friendships f
  join public.profiles p on p.id = case when f.requester = auth.uid() then f.addressee else f.requester end
  where auth.uid() in (f.requester, f.addressee)
  order by f.status desc, lower(p.username);
$$;

-- Profiles: yourself, people you've friended or asked, and people you share a folder with.
drop policy profiles_select on public.profiles;
create function private.can_see_profile(pid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select pid = auth.uid()
    or exists (select 1 from public.friendships f where (f.requester = auth.uid() and f.addressee = pid) or (f.addressee = auth.uid() and f.requester = pid))
    or exists (
      select 1 from public.folder_members m
      where m.user_id = pid and private.can_access_folder(m.folder_id)
    );
$$;
create policy profiles_select on public.profiles for select to authenticated using (private.can_see_profile(id));

-- ---------------------------------------------------------------------
-- Naming for shared folders
-- ---------------------------------------------------------------------

-- A name that doesn't clash with this person's own folders, note titles or
-- names they gave shared folders: "trip", then "trip group", "trip group 2"…
create function private.free_folder_name(uid uuid, base text, suffix text) returns text
language plpgsql stable security definer set search_path = '' as $$
declare candidate text := base; n int := 1;
begin
  loop
    if not exists (select 1 from public.folders f where f.owner_id = uid and lower(f.name) = lower(candidate))
       and not exists (select 1 from public.notes nt join public.folders f on f.id = nt.folder_id
                       where f.owner_id = uid and nt.title is not null and lower(nt.title) = lower(candidate))
       and not exists (select 1 from public.folder_members m where m.user_id = uid and lower(m.display_name) = lower(candidate)) then
      return candidate;
    end if;
    candidate := case when n = 1 then base || ' ' || suffix else base || ' ' || suffix || ' ' || n end;
    n := n + 1;
    if n > 500 then return base || ' ' || suffix || ' ' || substr(gen_random_uuid()::text, 1, 6); end if;
  end loop;
end $$;

-- Note titles in a shared folder don't need to avoid anyone's folder names.
create or replace function private.check_note_title(fid uuid, nid uuid, t text) returns void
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
  if not private.is_shared_folder(fid)
     and coalesce(current_setting('app.copying', true), '') <> 'on'
     and exists (select 1 from public.folders f where f.owner_id = owner and lower(f.name) = lower(t)) then
    raise exception 'NAMING: "%" is a folder name; note titles can''t match folder names', t
      using errcode = 'P0001';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Permission toggles in row-level security
-- ---------------------------------------------------------------------

drop policy folders_insert on public.folders;
drop policy folders_update on public.folders;
drop policy folders_delete on public.folders;
create policy folders_insert on public.folders for insert to authenticated
  with check (owner_id = (select auth.uid())
              and (parent_folder_id is null or private.perm(parent_folder_id, 'add')));
create policy folders_update on public.folders for update to authenticated
  using (private.can_access_folder(id) and private.perm(id, 'edit')
         and (owner_id = (select auth.uid()) or not private.is_share_root(id)))
  with check (parent_folder_id is null or private.perm(parent_folder_id, 'add'));
create policy folders_delete on public.folders for delete to authenticated
  using (private.perm(id, 'delete') and (owner_id = (select auth.uid()) or not private.is_share_root(id)));

drop policy notes_insert on public.notes;
drop policy notes_update on public.notes;
drop policy notes_delete on public.notes;
create policy notes_insert on public.notes for insert to authenticated
  with check (author_id = (select auth.uid()) and private.perm(folder_id, 'add'));
create policy notes_update on public.notes for update to authenticated
  using (private.perm(folder_id, 'edit')) with check (private.perm(folder_id, 'edit'));
create policy notes_delete on public.notes for delete to authenticated
  using (private.perm(folder_id, 'delete'));

drop policy versions_insert on public.note_versions;
drop policy versions_update on public.note_versions;
drop policy versions_delete on public.note_versions;
create policy versions_insert on public.note_versions for insert to authenticated
  with check (private.perm_note(note_id, 'add'));
create policy versions_update on public.note_versions for update to authenticated
  using (private.perm_note(note_id, 'edit')) with check (private.perm_note(note_id, 'edit'));
create policy versions_delete on public.note_versions for delete to authenticated
  using (private.perm_note(note_id, 'delete'));

drop policy entries_insert on public.entries;
drop policy entries_update on public.entries;
drop policy entries_delete on public.entries;
create policy entries_insert on public.entries for insert to authenticated
  with check (author_id = (select auth.uid()) and private.perm_version(version_id, 'add'));
create policy entries_update on public.entries for update to authenticated
  using (private.perm_version(version_id, 'edit')) with check (private.perm_version(version_id, 'edit'));
create policy entries_delete on public.entries for delete to authenticated
  using (private.perm_version(version_id, 'delete'));

drop policy items_insert on public.entry_items;
drop policy items_update on public.entry_items;
drop policy items_delete on public.entry_items;
create policy items_insert on public.entry_items for insert to authenticated
  with check (private.perm_entry(entry_id, 'add'));
create policy items_update on public.entry_items for update to authenticated
  using (private.perm_entry(entry_id, 'edit')) with check (private.perm_entry(entry_id, 'edit'));
create policy items_delete on public.entry_items for delete to authenticated
  using (private.perm_entry(entry_id, 'delete'));

drop policy media_insert on public.media;
drop policy media_update on public.media;
drop policy media_delete on public.media;
create policy media_insert on public.media for insert to authenticated
  with check (uploader_id = (select auth.uid()) and private.perm_media(entry_id, note_id, 'add'));
-- the uploader's device fills in display copies; others need "edit" (captions)
create policy media_update on public.media for update to authenticated
  using (private.can_access_media(entry_id, note_id)
         and (uploader_id = (select auth.uid()) or private.perm_media(entry_id, note_id, 'edit')))
  with check (private.can_access_media(entry_id, note_id));
create policy media_delete on public.media for delete to authenticated
  using (private.perm_media(entry_id, note_id, 'delete'));

drop policy dates_insert on public.note_dates;
drop policy dates_update on public.note_dates;
drop policy dates_delete on public.note_dates;
create policy dates_insert on public.note_dates for insert to authenticated
  with check (private.perm_version(version_id, 'add'));
create policy dates_update on public.note_dates for update to authenticated
  using (private.perm_version(version_id, 'edit')) with check (private.perm_version(version_id, 'edit'));
create policy dates_delete on public.note_dates for delete to authenticated
  using (private.perm_version(version_id, 'delete'));

drop policy whiteboards_insert on public.whiteboards;
drop policy whiteboards_update on public.whiteboards;
drop policy whiteboards_delete on public.whiteboards;
create policy whiteboards_insert on public.whiteboards for insert to authenticated
  with check (private.perm_note(note_id, 'add'));
create policy whiteboards_update on public.whiteboards for update to authenticated
  using (private.perm_note(note_id, 'edit')) with check (private.perm_note(note_id, 'edit'));
create policy whiteboards_delete on public.whiteboards for delete to authenticated
  using (private.perm_note(note_id, 'delete'));

-- ---------------------------------------------------------------------
-- Things can't be moved out of a share (or in, by someone who'd lose them)
-- ---------------------------------------------------------------------

-- People who reach old_fid but not new_fid (and weren't invited to `own` itself;
-- every folder's owner has a row on it, which doesn't count).
create function private.would_lose(old_fid uuid, new_fid uuid, own uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select unnest(case when old_fid is null then '{}'::uuid[] else private.folder_member_ids(old_fid) end)
    except
    select unnest(case when new_fid is null then '{}'::uuid[] else private.folder_member_ids(new_fid) end)
    except
    select m.user_id from public.folder_members m where m.folder_id = own and m.role <> 'owner'
  );
$$;

-- Moving something into a place more people can see is fine for your own private
-- things; other people's things (from a shared folder) can't be carried to new eyes.
create function private.would_expose(old_fid uuid, new_fid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.would_lose(new_fid, old_fid, null)
     and exists (
       select 1 from unnest(case when old_fid is null then '{}'::uuid[] else private.folder_member_ids(old_fid) end) u
       where u <> auth.uid()
     );
$$;

create function private.guard_folder_move() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.parent_folder_id is distinct from old.parent_folder_id
     and coalesce(current_setting('app.copying', true), '') <> 'on'
     and (new.parent_folder_id is null or private.can_access_folder(new.parent_folder_id))
     and private.would_lose(old.parent_folder_id, new.parent_folder_id, new.id) then
    raise exception 'A folder can''t be moved out of a shared folder (the others would lose it)' using errcode = 'P0001';
  end if;
  if new.parent_folder_id is distinct from old.parent_folder_id
     and coalesce(current_setting('app.copying', true), '') <> 'on'
     and new.parent_folder_id is not null and old.parent_folder_id is not null
     and private.would_expose(old.parent_folder_id, new.parent_folder_id) then
    raise exception 'Things from a shared folder can''t be moved where other people would see them' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger b_share_move before update on public.folders for each row execute function private.guard_folder_move();

create function private.guard_note_move() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- (a move into a folder you can't reach is refused by row-level security instead)
  if new.folder_id <> old.folder_id and private.can_access_folder(new.folder_id)
     and private.would_lose(old.folder_id, new.folder_id, null) then
    raise exception 'A note can''t be moved out of a shared folder (the others would lose it)' using errcode = 'P0001';
  end if;
  if new.folder_id <> old.folder_id and private.would_expose(old.folder_id, new.folder_id) then
    raise exception 'Things from a shared folder can''t be moved where other people would see them' using errcode = 'P0001';
  end if;
  if new.author_id <> old.author_id then
    raise exception 'That field can''t be changed' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger b_share_move before update on public.notes for each row execute function private.guard_note_move();

-- Bubbles, items, dates and pictures stay where they were made.
create function private.guard_reparent() returns trigger
language plpgsql set search_path = '' as $$
declare moved boolean;
begin
  -- each table's check is its own statement (plpgsql plans a whole expression at once)
  if tg_table_name = 'entries' then
    -- (and nobody can make a bubble look like someone else wrote it)
    moved := new.version_id <> old.version_id or new.author_id <> old.author_id;
  elsif tg_table_name = 'entry_items' then
    moved := new.entry_id <> old.entry_id;
  elsif tg_table_name = 'note_versions' then
    moved := new.note_id <> old.note_id;
  elsif tg_table_name = 'note_dates' then
    moved := new.version_id <> old.version_id or new.entry_id is distinct from old.entry_id;
  else
    moved := new.entry_id is distinct from old.entry_id or new.note_id is distinct from old.note_id
             or (new.uploader_id <> old.uploader_id and coalesce(current_setting('app.copying', true), '') <> 'on');
  end if;
  if moved then
    raise exception 'That can''t be moved' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger b_reparent before update on public.entries for each row execute function private.guard_reparent();
create trigger b_reparent before update on public.entry_items for each row execute function private.guard_reparent();
create trigger b_reparent before update on public.note_versions for each row execute function private.guard_reparent();
create trigger b_reparent before update on public.note_dates for each row execute function private.guard_reparent();
create trigger b_reparent before update on public.media for each row execute function private.guard_reparent();

-- media.copy_of: set only when someone leaves a folder and keeps a copy; the media
-- function then copies the stored files from that row.
alter table public.media add column copy_of uuid;
create function private.guard_copy_of() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.copy_of is distinct from (case when tg_op = 'UPDATE' then old.copy_of else null end)
     and coalesce(current_setting('app.copying', true), '') <> 'on' then
    raise exception 'That field can''t be set' using errcode = 'P0001';
  end if;
  return new;
end $$;
create trigger b_copy_of before insert or update on public.media for each row execute function private.guard_copy_of();

-- The media function asks this for the files of a copy whose source the caller
-- can no longer see (they left the folder). Only the copy's own uploader gets an answer.
create function public.media_copy_source(p_copy uuid)
returns table (id uuid, uploader_id uuid, original_name text, display jsonb)
language sql stable security definer set search_path = '' as $$
  select s.id, s.uploader_id, s.original_name, s.display
  from public.media c join public.media s on s.id = c.copy_of
  where c.id = p_copy and c.uploader_id = auth.uid();
$$;
revoke all on function public.media_copy_source(uuid) from public, anon;
grant execute on function public.media_copy_source(uuid) to authenticated;

-- the owner of a folder can change only while it's handed over (see detach_member)
create or replace function private.folders_before_update() returns trigger
language plpgsql set search_path = '' as $$
declare cur uuid; depth int := 0;
begin
  if (new.owner_id <> old.owner_id and coalesce(current_setting('app.copying', true), '') <> 'on')
     or new.is_main <> old.is_main or new.created_at <> old.created_at then
    raise exception 'That field can''t be changed' using errcode = 'P0001';
  end if;
  if old.is_main and (new.name <> old.name or new.parent_folder_id is distinct from old.parent_folder_id) then
    raise exception 'The main folder can''t be renamed or moved' using errcode = 'P0001';
  end if;
  if new.name <> old.name or new.owner_id <> old.owner_id then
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

-- ---------------------------------------------------------------------
-- Invites and membership
-- ---------------------------------------------------------------------

create table public.folder_invites (
  id          uuid primary key default gen_random_uuid(),
  folder_id   uuid not null references public.folders(id) on delete cascade,
  inviter     uuid not null references public.profiles(id) on delete cascade,
  invitee     uuid not null references public.profiles(id) on delete cascade,
  created_at  timestamptz not null default now(),
  unique (folder_id, invitee)
);
alter table public.folder_invites enable row level security;
create policy invites_select on public.folder_invites for select to authenticated
  using (invitee = (select auth.uid()) or inviter = (select auth.uid()) or private.can_access_folder(folder_id));
revoke all on public.folder_invites from anon, authenticated;
grant select on public.folder_invites to authenticated;

create function public.invite_to_folder(p_folder uuid, p_users uuid[]) returns int
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); f public.folders; u uuid; sent int := 0; room int; inv uuid;
begin
  select * into f from public.folders x where x.id = p_folder;
  if not found or not private.can_access_folder(p_folder) then raise exception 'Folder not found' using errcode = 'P0001'; end if;
  if f.is_main then raise exception 'The main folder can''t be shared' using errcode = 'P0001'; end if;
  if not private.perm(p_folder, 'invite') then raise exception 'You can''t invite people to this folder' using errcode = '42501'; end if;
  room := private.max_members() - cardinality(private.folder_member_ids(p_folder))
          - (select count(*) from public.folder_invites i where i.folder_id = p_folder);
  foreach u in array coalesce(p_users, '{}') loop
    continue when u = me or u = any (private.folder_member_ids(p_folder));
    continue when exists (select 1 from public.folder_invites i where i.folder_id = p_folder and i.invitee = u);
    if not private.are_friends(me, u) then raise exception 'You can only invite friends' using errcode = 'P0001'; end if;
    if room <= 0 then raise exception 'A shared folder can have at most % people', private.max_members() using errcode = 'P0001'; end if;
    insert into public.folder_invites (folder_id, inviter, invitee) values (p_folder, me, u) returning id into inv;
    perform private.notify(u, 'invite', 'Folder invite',
      private.display_of(me) || ' invited you to “' || f.name || '”.', '{"name":"friends"}', 'invite:' || inv);
    room := room - 1;
    sent := sent + 1;
  end loop;
  return sent;
end $$;

create function public.my_invites()
returns table (invite_id uuid, folder_id uuid, folder_name text, folder_color text, inviter_name text, members int, created_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select i.id, f.id, f.name, f.color, private.display_of(i.inviter), cardinality(private.folder_member_ids(f.id)), i.created_at
  from public.folder_invites i join public.folders f on f.id = i.folder_id
  where i.invitee = auth.uid()
  order by i.created_at desc;
$$;

create function public.respond_folder_invite(p_invite uuid, p_accept boolean) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); i public.folder_invites; f public.folders; other uuid;
begin
  select * into i from public.folder_invites x where x.id = p_invite and x.invitee = me;
  if not found then raise exception 'That invite is gone' using errcode = 'P0001'; end if;
  delete from public.folder_invites where id = p_invite;
  delete from public.notifications n where n.user_id = me and n.ref_key = 'invite:' || p_invite;
  if not p_accept then return null; end if;
  select * into f from public.folders x where x.id = i.folder_id;
  if cardinality(private.folder_member_ids(f.id)) >= private.max_members() then
    raise exception 'That folder is full' using errcode = 'P0001';
  end if;
  insert into public.folder_members (folder_id, user_id, role, can_add, can_edit, can_delete, can_invite, display_name)
  values (f.id, me, 'member', true, true, true, false, private.free_folder_name(me, f.name, 'group'))
  on conflict (folder_id, user_id) do nothing;
  update public.folders set is_shared = true where id = f.id;
  foreach other in array private.folder_member_ids(f.id) loop
    continue when other = me;
    perform private.notify(other, 'invite', 'Joined “' || f.name || '”', private.display_of(me) || ' joined the folder.',
      jsonb_build_object('name', 'folder', 'id', f.id), 'joined:' || f.id || ':' || me);
  end loop;
  return f.id;
end $$;

-- The folder's owner changes what a member may do.
create function public.set_member_permissions(p_folder uuid, p_user uuid, p_add boolean, p_edit boolean, p_delete boolean, p_invite boolean) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.folders f where f.id = p_folder and f.owner_id = auth.uid()) then
    raise exception 'Only the folder''s owner can change that' using errcode = '42501';
  end if;
  update public.folder_members m
  set can_add = p_add, can_edit = p_edit, can_delete = p_delete, can_invite = p_invite
  where m.folder_id = p_folder and m.user_id = p_user and m.role <> 'owner';
end $$;

-- A shared folder's name, for me only.
create function public.set_my_folder_name(p_folder uuid, p_name text) returns void
language plpgsql security definer set search_path = '' as $$
declare problem text;
begin
  p_name := btrim(p_name);
  problem := private.name_problem(p_name);
  if problem is not null then raise exception 'NAMING: %', problem using errcode = 'P0001'; end if;
  if private.free_folder_name(auth.uid(), p_name, 'group') <> p_name
     and not exists (select 1 from public.folder_members m where m.folder_id = p_folder and m.user_id = auth.uid() and lower(m.display_name) = lower(p_name)) then
    raise exception 'NAMING: You already have something called "%"', p_name using errcode = 'P0001';
  end if;
  update public.folder_members m set display_name = p_name where m.folder_id = p_folder and m.user_id = auth.uid();
  if not found then raise exception 'You''re not in that folder' using errcode = 'P0001'; end if;
end $$;

create function public.set_folder_reminders(p_folder uuid, p_on boolean) returns void
language sql security definer set search_path = '' as $$
  update public.folder_members m set reminders_opt_out = not p_on where m.folder_id = p_folder and m.user_id = auth.uid();
$$;

-- Every folder I can reach (the app drops local copies of folders I've lost).
create function public.my_folder_ids() returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(distinct t.id), '{}')
  from public.folder_members m, lateral private.subtree(m.folder_id) t
  where m.user_id = auth.uid();
$$;

-- ---------------------------------------------------------------------
-- Leaving: the person leaving gets their own copy of everything
-- ---------------------------------------------------------------------

-- Copies the folder subtree for uid. Pictures and videos get new rows marked
-- copy_of; the media function copies their files into uid's storage.
create function private.copy_subtree_for(p_root uuid, uid uuid, root_name text) returns uuid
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

  insert into public.note_dates (version_id, entry_id, start_date, end_date, start_time, end_time, repeats_yearly, reminder, reminder_offset, created_at)
  select (select new from _copy_map where old = d.version_id), (select new from _copy_map where old = d.entry_id),
         d.start_date, d.end_date, d.start_time, d.end_time, d.repeats_yearly, d.reminder, d.reminder_offset, d.created_at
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

-- Takes uid out of the shared folder p_root: folders they made in it stay, handed
-- to the folder's owner; their memberships inside it end.
create function private.detach_member(p_root uuid, uid uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare root_owner uuid; rec record;
begin
  perform set_config('app.copying', 'on', true);
  select owner_id into root_owner from public.folders where id = p_root;
  for rec in select f.* from private.subtree(p_root) t join public.folders f on f.id = t.id
             where f.owner_id = uid and f.id <> p_root order by t.depth loop
    update public.folders
    set owner_id = root_owner, name = private.free_folder_name(root_owner, rec.name, 'from ' || private.display_of(uid))
    where id = rec.id;
  end loop;
  delete from public.folder_members m where m.user_id = uid and m.folder_id in (select id from private.subtree(p_root));
  delete from public.edit_locks l where l.user_id = uid;
  if not private.is_share_root(p_root) then
    update public.folders set is_shared = false where id = p_root;
  end if;
end $$;

create function public.leave_folder(p_folder uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); m public.folder_members; f public.folders; copy uuid; other uuid;
begin
  select * into m from public.folder_members x where x.folder_id = p_folder and x.user_id = me;
  select * into f from public.folders x where x.id = p_folder;
  if m.folder_id is null or f.owner_id = me then
    raise exception 'You can only leave a folder someone shared with you' using errcode = 'P0001';
  end if;
  perform private.detach_member(p_folder, me);
  copy := private.copy_subtree_for(p_folder, me, coalesce(m.display_name, f.name));
  foreach other in array private.folder_member_ids(p_folder) loop
    perform private.notify(other, 'invite', 'Left “' || f.name || '”', private.display_of(me) || ' left the folder.',
      jsonb_build_object('name', 'folder', 'id', f.id), 'left:' || f.id || ':' || me);
  end loop;
  return copy;
end $$;

-- The owner takes someone out (they keep a copy, as if they'd left).
create function public.remove_member(p_folder uuid, p_user uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare f public.folders; m public.folder_members;
begin
  select * into f from public.folders x where x.id = p_folder;
  if f.owner_id is distinct from auth.uid() then
    raise exception 'Only the folder''s owner can remove people' using errcode = '42501';
  end if;
  select * into m from public.folder_members x where x.folder_id = p_folder and x.user_id = p_user;
  if m.folder_id is null or p_user = f.owner_id then raise exception 'They''re not in this folder' using errcode = 'P0001'; end if;
  perform private.detach_member(p_folder, p_user);
  perform private.copy_subtree_for(p_folder, p_user, coalesce(m.display_name, f.name));
  perform private.notify(p_user, 'invite', 'Removed from “' || coalesce(m.display_name, f.name) || '”',
    'You have your own copy of it now.', '{"name":"folders"}', 'removed:' || f.id || ':' || p_user);
end $$;

-- The owner ends sharing: everyone else keeps their own copy.
create function public.stop_sharing(p_folder uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare u uuid;
begin
  if not exists (select 1 from public.folders f where f.id = p_folder and f.owner_id = auth.uid()) then
    raise exception 'Only the folder''s owner can stop sharing' using errcode = '42501';
  end if;
  for u in select m.user_id from public.folder_members m join public.folders f on f.id = m.folder_id
           where m.folder_id = p_folder and m.user_id <> f.owner_id loop
    perform public.remove_member(p_folder, u);
  end loop;
  delete from public.folder_invites where folder_id = p_folder;
  update public.folders set is_shared = false where id = p_folder;
end $$;

-- ---------------------------------------------------------------------
-- Edit locks: one person edits a bubble at a time (released after 2 idle minutes)
-- ---------------------------------------------------------------------

create table public.edit_locks (
  entry_id          uuid primary key references public.entries(id) on delete cascade,
  user_id           uuid not null references public.profiles(id) on delete cascade,
  locked_at         timestamptz not null default now(),
  last_activity_at  timestamptz not null default now()
);
alter table public.edit_locks enable row level security;
create policy edit_locks_select on public.edit_locks for select to authenticated using (private.can_access_entry(entry_id));
revoke all on public.edit_locks from anon, authenticated;
grant select on public.edit_locks to authenticated;

-- Start (or keep) editing: {"ok": true} or {"ok": false, "holder": "Sam"}.
create function public.acquire_edit_lock(p_entry uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare me uuid := auth.uid(); l public.edit_locks;
begin
  if not private.perm_entry(p_entry, 'edit') then
    return jsonb_build_object('ok', false, 'holder', null, 'reason', 'You can''t edit in this folder.');
  end if;
  select * into l from public.edit_locks x where x.entry_id = p_entry for update;
  if found and l.user_id <> me and l.last_activity_at > now() - interval '2 minutes' then
    return jsonb_build_object('ok', false, 'holder', private.display_of(l.user_id));
  end if;
  insert into public.edit_locks (entry_id, user_id) values (p_entry, me)
  on conflict (entry_id) do update
    set user_id = me,
        locked_at = case when public.edit_locks.user_id = me then public.edit_locks.locked_at else now() end,
        last_activity_at = now();
  return jsonb_build_object('ok', true);
end $$;

create function public.release_edit_lock(p_entry uuid) returns void
language sql security definer set search_path = '' as $$
  delete from public.edit_locks l where l.entry_id = p_entry and l.user_id = auth.uid();
$$;

-- ---------------------------------------------------------------------
-- Offline edits that meet a changed bubble keep both versions
-- ---------------------------------------------------------------------

-- An entries update may carry "_base_body" (the text the edit started from). If
-- someone else changed the bubble meanwhile, the edit is added as a new bubble
-- instead of overwriting theirs.
create or replace function public.apply_batch(ops jsonb) returns void
language plpgsql security invoker set search_path = '' as $$
declare
  op jsonb; t text; keycol text; cols text; kind text; cur_body text; cur_version uuid; cur_side text; cur_type text;
  n int; visible boolean;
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

    if t = 'entries' and kind = 'update' and (op -> 'row') ? '_base_body' and (op -> 'row') ? 'body' then
      select e.body, e.version_id, e.side, e.type into cur_body, cur_version, cur_side, cur_type
      from public.entries e where e.id = (op -> 'row' ->> 'id')::uuid;
      if found and cur_type = 'text'
         and cur_body <> (op -> 'row' ->> '_base_body') and cur_body <> (op -> 'row' ->> 'body') then
        insert into public.entries (version_id, author_id, side, type, body, created_at, edited_at)
        values (cur_version, auth.uid(), cur_side, 'text', op -> 'row' ->> 'body', now(), now());
        continue;
      end if;
    end if;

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

-- ---------------------------------------------------------------------
-- Who may call what
-- ---------------------------------------------------------------------
revoke all on function
  public.send_friend_request(text), public.respond_friend_request(uuid, boolean), public.remove_friend(uuid),
  public.my_friends(), public.invite_to_folder(uuid, uuid[]), public.my_invites(), public.respond_folder_invite(uuid, boolean),
  public.set_member_permissions(uuid, uuid, boolean, boolean, boolean, boolean), public.set_my_folder_name(uuid, text),
  public.set_folder_reminders(uuid, boolean), public.my_folder_ids(), public.leave_folder(uuid), public.remove_member(uuid, uuid),
  public.stop_sharing(uuid), public.acquire_edit_lock(uuid), public.release_edit_lock(uuid)
from public, anon;
grant execute on function
  public.send_friend_request(text), public.respond_friend_request(uuid, boolean), public.remove_friend(uuid),
  public.my_friends(), public.invite_to_folder(uuid, uuid[]), public.my_invites(), public.respond_folder_invite(uuid, boolean),
  public.set_member_permissions(uuid, uuid, boolean, boolean, boolean, boolean), public.set_my_folder_name(uuid, text),
  public.set_folder_reminders(uuid, boolean), public.my_folder_ids(), public.leave_folder(uuid), public.remove_member(uuid, uuid),
  public.stop_sharing(uuid), public.acquire_edit_lock(uuid), public.release_edit_lock(uuid)
to authenticated;

-- Housekeeping from the security check: Supabase's own rls_auto_enable() helper is
-- an event-trigger function nobody needs to call over the API.
do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'rls_auto_enable') then
    execute 'revoke execute on function public.rls_auto_enable() from public, anon, authenticated';
  end if;
end $$;
