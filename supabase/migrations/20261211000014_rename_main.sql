-- The main folder can be renamed (it still can't be moved, shared or deleted).
create or replace function private.folders_before_update() returns trigger
language plpgsql set search_path = '' as $$
declare cur uuid; depth int := 0;
begin
  if (new.owner_id <> old.owner_id and coalesce(current_setting('app.copying', true), '') <> 'on')
     or new.is_main <> old.is_main or new.created_at <> old.created_at then
    raise exception 'That field can''t be changed' using errcode = 'P0001';
  end if;
  if old.is_main and new.parent_folder_id is distinct from old.parent_folder_id then
    raise exception 'The main folder can''t be moved' using errcode = 'P0001';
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
