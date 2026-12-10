-- Stage 8: link previews. A shared cache of what public web pages say about
-- themselves (title, description, picture), filled by the "preview" Edge Function.
-- Nothing personal is stored: just the address and what the page published.
create table public.link_previews (
  url          text primary key,
  final_url    text,
  title        text,
  description  text,
  image        text,
  site         text,
  failed       boolean not null default false,
  fetched_at   timestamptz not null default now()
);
-- Only the function reads and writes it (with the service role): people never see
-- which addresses anyone else previewed.
alter table public.link_previews enable row level security;
revoke all on public.link_previews from anon, authenticated;
