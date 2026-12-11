-- Usernames can't be rude: no curse words, slurs or bodily-function words, including
-- spellings that swap letters for numbers (p00p, a55, sh1t). Checked when a username is
-- made or changed, so names that already exist keep working (poopbutt123 stays, by request).

-- Words banned anywhere in a username.
create or replace function private.banned_anywhere() returns text[]
language sql immutable set search_path = '' as $$
  select array[
    -- curse words
    'fuck','fuk','fck','phuck','shit','shyt','bitch','biatch','cunt','bastard','asshole','arsehole',
    'dickhead','douche','motherf','wank','twat','bollock','bullshit','horseshit','jackass','dumbass',
    'smartass','badass','slut','whore','pussy','cock','dick','penis','vagina','dildo','boner','jizz',
    'porn','boob','damn','piss','bugger','bellend','tosser','skank','milf',
    -- bodily functions
    'poop','poo','pee','fart','turd','butt','booger','snot','puke','vomit','barf','diarrhea',
    'diarrhoea','urine','feces','faeces','queef','smegma','sperm','semen','burp','dookie','doodoo',
    'crap','shart','pube',
    -- slurs
    'nigger','nigga','negro','chink','gook','kike','wetback','beaner','raghead','towelhead','coon',
    'faggot','fagot','dyke','tranny','retard','spaz','honky','chingchong','kaffir','spic','paki'
  ]
$$;

-- Short words banned only as a whole part of the name (start, end, or between _ ),
-- so everyday words that contain them stay allowed.
create or replace function private.banned_edges() returns text[]
language sql immutable set search_path = '' as $$
  select array['ass','arse','cum','tit','tits','hoe','anus','anal','fag','jap','niga','prick']
$$;

-- Everyday words that contain a banned one; they're set aside before checking.
create or replace function private.allowed_words() returns text[]
language sql immutable set search_path = '' as $$
  select array[
    'class','pass','bass','mass','grass','glass','brass','lass','sass','compass','bypass','harass','embarrass','morass',
    'assist','assem','assum','assur','assign','assort','assault','assess','asset','assas','massage','cassette','passion',
    'title','titan','petit','constitut','institut','tithe','titus','stitch','button','butter','butte','rebut','buttress',
    'cucumber','circum','document','accumul','scum','cocktail','peacock','hancock','cockpit','cockatoo','cockroach',
    'shuttlecock','dickens','dickinson','benedick','pool','poodle','spoon','shampoo','poor','harpoon','pooh','pooch',
    'peek','peel','peer','toupee','teepee','rupee','speed','speech','sweep','farther','fartlek','saturday',
    'basement','raccoon','cocoon','tycoon','spice','spicy','despicable','japan','pakistan','analy','canal','banal',
    'janus','manus','shoe','hoedown','prickly','scrap','crapp','scunthorpe','cumber','dickson',
    'hitchcock','babcock','spook','pooja','puberty','swank'
  ]
$$;

-- p00p → poop, a55 → ass, sh1t → shit (1 is tried as both i and l), anything else splits the name into parts
create or replace function private.name_is_banned(u text) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  v text;
  w text;
  pat text;
begin
  foreach v in array array[
    translate(lower(u), '013457 89@$!', 'oieast bgasi'),
    translate(lower(u), '013457 89@$!', 'oleast bgasi')
  ] loop
    v := regexp_replace(v, '[^a-z]', '-', 'g');
    foreach w in array private.allowed_words() loop
      v := replace(v, w, '-');
    end loop;
    foreach w in array private.banned_anywhere() loop
      -- stretched letters count too (fuuuck, poooop)
      pat := regexp_replace(w, '(.)', '\1+', 'g');
      if v ~ pat then return true; end if;
    end loop;
    foreach w in array private.banned_edges() loop
      pat := regexp_replace(w, '(.)', '\1+', 'g');
      if v ~ ('(^|-)' || pat) or v ~ (pat || '($|-)') then return true; end if;
    end loop;
  end loop;
  return false;
end $$;

-- What's wrong with a username, or null when it can be used (sign-up shows this).
create or replace function public.username_problem(u text) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when lower(coalesce(u, '')) !~ '^[a-z0-9_]{3,20}$' then 'Use 3 to 20 characters: letters, numbers or _.'
    when private.name_is_banned(u) then 'That username isn’t allowed. Please pick another.'
    when exists (select 1 from public.profiles p where lower(p.username) = lower(u)) then 'That username is taken.'
    else null
  end
$$;
revoke all on function public.username_problem(text) from public;
grant execute on function public.username_problem(text) to anon, authenticated;

create or replace function public.username_available(u text) returns boolean
language sql stable security definer set search_path = '' as $$
  select public.username_problem(u) is null
$$;

-- enforced on the server too: a new account, or a username changed later
create or replace function private.profiles_name_rules() returns trigger
language plpgsql set search_path = '' as $$
begin
  if (tg_op = 'INSERT' or new.username is distinct from old.username) and private.name_is_banned(new.username) then
    raise exception 'That username isn''t allowed. Please pick another.' using errcode = 'P0001';
  end if;
  if new.display_name is distinct from coalesce(old.display_name, '') or tg_op = 'INSERT' then
    new.display_name := btrim(new.display_name);
    if length(new.display_name) > 40 then
      raise exception 'Keep your name to 40 characters' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;

drop trigger if exists name_rules on public.profiles;
create trigger name_rules before insert or update on public.profiles
  for each row execute function private.profiles_name_rules();
