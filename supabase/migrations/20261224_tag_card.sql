-- 標籤成績: how often a tagged main-board name fell 10% or more within 10 price days (crawler/tags.py).
-- One row per market, list date and tag; tag 'all' is that day's whole board. Past rows never change. Safe to re-run.
create table if not exists public.tag_card (
  market   text not null check (market in ('us', 'tw')),
  as_of    date not null,
  tag      text not null,
  exit_day date,
  n        int  not null,
  drops    int  not null,   -- of which closed 10% or more below the list date at least once
  excess   numeric,         -- mean 10-day return minus that day's board mean
  primary key (market, as_of, tag)
);
alter table public.tag_card enable row level security;
drop policy if exists read_authenticated on public.tag_card;
create policy read_authenticated on public.tag_card for select to authenticated using (true);
revoke all on public.tag_card from anon, authenticated;
grant select on public.tag_card to authenticated;
grant all on public.tag_card to service_role;
