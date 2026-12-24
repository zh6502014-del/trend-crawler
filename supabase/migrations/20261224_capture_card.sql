-- 漏抓率: how many of the biggest later winners and losers were on the main board (crawler/capture.py).
-- One row per market, list date and horizon; past rows never change. Safe to re-run.
create table if not exists public.capture_card (
  market     text not null check (market in ('us', 'tw')),
  as_of      date not null,
  horizon    int  not null,
  exit_day   date,
  n          int  not null,   -- scored names with both prices
  board_n    int  not null,   -- of which on the main board: board_n / n is the blind-pick rate
  tail_n     int  not null,   -- size of the best 10% and of the worst 10%
  win_board  int  not null,   -- winners on the board
  win_gated  int  not null,   -- winners outside the price / volume / cap / data gates
  lose_board int  not null,
  lose_gated int  not null,
  win_cut    numeric,         -- return needed to be a winner
  lose_cut   numeric,
  primary key (market, as_of, horizon)
);
alter table public.capture_card enable row level security;
drop policy if exists read_authenticated on public.capture_card;
create policy read_authenticated on public.capture_card for select to authenticated using (true);
revoke all on public.capture_card from anon, authenticated;
grant select on public.capture_card to authenticated;
grant all on public.capture_card to service_role;
