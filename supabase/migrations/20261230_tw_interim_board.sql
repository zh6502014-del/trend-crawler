-- 台股暫行榜 (crawler/tw_interim.py): newest session only, separate from tw_scores and the report card. Safe to re-run.
create table if not exists public.tw_interim_board (
  as_of       date not null,
  ticker      text not null,
  rank        int not null,
  score       numeric not null,      -- average percentile of the two revenue growth rates, not comparable with tw_scores
  name        text,
  sector      text,
  exchange    text,
  ym          text,                  -- revenue month, ROC calendar
  price       numeric,
  mkt_cap     numeric,
  dollar_vol  numeric,               -- average of the stored sessions, up to 20
  rev_yoy     numeric,
  rev_cum_yoy numeric,
  ret_20d     numeric,               -- null until 21 sessions are stored; shown only
  price_days  int,
  primary key (as_of, ticker)
);
alter table public.tw_interim_board enable row level security;
drop policy if exists read_authenticated on public.tw_interim_board;
create policy read_authenticated on public.tw_interim_board for select to authenticated using (true);
revoke all on public.tw_interim_board from anon, authenticated;
grant select on public.tw_interim_board to authenticated;
grant all on public.tw_interim_board to service_role;
