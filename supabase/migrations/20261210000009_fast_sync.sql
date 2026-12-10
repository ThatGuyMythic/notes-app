-- Faster sync.
-- 1. sync_pull: everything a device needs after a change, in one request instead of
--    seventeen (changed rows of every table, deletions, which folders it can reach,
--    folder memberships). Row-level security still decides what each person gets.
-- 2. Realtime: changes are announced so other devices sync within a second or two
--    instead of on their 30-second check. Only inserts and updates are announced
--    (deletions travel as sync_deletions inserts), each checked against row-level security.

create function public.sync_pull(p_since jsonb, p_after_deletion bigint, p_limit int default 500)
returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  t text; since timestamptz; rows jsonb; out jsonb := '{}'::jsonb; ids uuid[];
  tabs constant text[] := array['profiles','settings','folders','notes','note_versions','entries','entry_items','media',
                                'note_dates','whiteboards','link_folders','saved_links','entry_edits'];
begin
  if auth.uid() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  p_limit := least(greatest(coalesce(p_limit, 500), 1), 1000);
  foreach t in array tabs loop
    since := nullif(p_since ->> t, '')::timestamptz;
    -- two separate queries so "changed since" always uses the updated_at index
    -- (an "is null or" condition made Postgres check every row against the access rules)
    if since is null then
      execute format(
        'select coalesce(jsonb_agg(to_jsonb(x) order by x.updated_at), ''[]''::jsonb)
           from (select * from public.%I order by updated_at limit $1) x', t)
        into rows using p_limit;
    else
      execute format(
        'select coalesce(jsonb_agg(to_jsonb(x) order by x.updated_at), ''[]''::jsonb)
           from (select * from public.%I where updated_at > $1 order by updated_at limit $2) x', t)
        into rows using since, p_limit;
    end if;
    out := out || jsonb_build_object(t, rows);
  end loop;
  ids := public.my_folder_ids();
  return jsonb_build_object(
    'tables', out,
    'limit', p_limit,
    'deletions', coalesce((
      select jsonb_agg(jsonb_build_object('id', d.id, 'table_name', d.table_name, 'row_id', d.row_id) order by d.id)
      from (select * from public.sync_deletions s where s.id > coalesce(p_after_deletion, 0) order by s.id limit 1000) d), '[]'::jsonb),
    'folder_ids', to_jsonb(ids),
    'members', coalesce((select jsonb_agg(to_jsonb(m)) from public.folder_members m where m.folder_id = any (ids)), '[]'::jsonb)
  );
end $$;
revoke all on function public.sync_pull(jsonb, bigint, int) from public, anon;
grant execute on function public.sync_pull(jsonb, bigint, int) to authenticated;

-- Announce changes (Supabase's realtime publication; absent on a plain Postgres).
do $$
declare t text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach t in array array['folders','folder_members','notes','note_versions','entries','entry_items','media','note_dates',
                             'whiteboards','entry_edits','sync_deletions','notifications','settings','link_folders','saved_links'] loop
      if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
        execute format('alter publication supabase_realtime add table public.%I', t);
      end if;
    end loop;
  end if;
end $$;
