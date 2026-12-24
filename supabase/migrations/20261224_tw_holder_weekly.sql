-- Weekly 集保戶股權分散表 summary per scored Taiwan stock (crawler/tw_holders.py).
-- TDCC open data only offers the latest week, so rows here cannot be fetched again. Safe to re-run.
create table if not exists public.tw_holder_weekly (
  as_of           date not null,       -- TDCC data date (last business day of the week)
  ticker          text not null,
  big1000_pct     numeric,             -- % of shares held in lots of more than 1,000 (千張大戶)
  big1000_holders int,
  big400_pct      numeric,             -- more than 400 lots, including the above
  big400_holders  int,
  retail_pct      numeric,             -- up to 100 lots
  total_holders   int,
  primary key (as_of, ticker)
);
create index if not exists tw_holder_weekly_ticker on public.tw_holder_weekly (ticker, as_of desc);
alter table public.tw_holder_weekly enable row level security;
drop policy if exists read_authenticated on public.tw_holder_weekly;
create policy read_authenticated on public.tw_holder_weekly for select to authenticated using (true);
revoke all on public.tw_holder_weekly from anon, authenticated;
grant select on public.tw_holder_weekly to authenticated;
grant all on public.tw_holder_weekly to service_role;
