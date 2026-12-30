-- Taiwan market (TWSE + TPEx). Separate tables so the US tables and views are untouched. Safe to re-run.

create table if not exists public.tw_entities (
  ticker text primary key, name text, sector text, exchange text, updated_at timestamptz
);
create table if not exists public.tw_signals (
  ticker text not null, as_of date not null,
  price numeric, mkt_cap numeric, dollar_vol numeric,          -- TWD; dollar_vol = 20-day average traded value
  ret_1m numeric, ret_3m numeric, ret_6m numeric, rs_6m numeric, dist_high numeric,
  rev_yoy numeric, rev_cum_yoy numeric, rev_streak integer, ym text, shares_out numeric,
  primary key (ticker, as_of)
);
create table if not exists public.tw_scores (
  ticker text not null, as_of date not null,
  board text not null check (board in ('tw_main','tw_watch')),
  rank integer, score numeric, growth numeric, validated numeric, accessibility numeric, attention numeric,
  flags text[] not null default '{}',
  primary key (ticker, as_of)
);
create index if not exists tw_scores_asof_board_idx on public.tw_scores (as_of, board, rank);
create table if not exists public.tw_price_days (day date primary key, bars jsonb not null);

-- Server-only cache; observation time is not historical filing time.
create table if not exists public.tw_revenue_months (
  exchange text not null check (exchange in ('TWSE', 'TPEx')),
  ym date not null,
  bars jsonb not null,
  fetched_at timestamptz not null,
  primary key (exchange, ym)
);
alter table public.tw_revenue_months enable row level security;
grant all on public.tw_revenue_months to service_role;
alter table public.tw_signals add column if not exists rev_3m_yoy numeric;
alter table public.tw_signals add column if not exists rev_prev_3m_yoy numeric;
alter table public.tw_signals add column if not exists rev_accel numeric;
alter table public.tw_signals add column if not exists revenue_months integer;
alter table public.tw_signals add column if not exists revenue_streak_months integer;
alter table public.tw_signals add column if not exists revenue_as_of date;
alter table public.tw_signals add column if not exists revenue_observed_at timestamptz;
alter table public.tw_signals add column if not exists revenue_history_status text;
alter table public.tw_signals add column if not exists scoring_version text;


alter table public.tw_entities   enable row level security;
alter table public.tw_signals    enable row level security;
alter table public.tw_scores     enable row level security;
alter table public.tw_price_days enable row level security;
do $$
declare t text;
begin
  foreach t in array array['tw_entities','tw_signals','tw_scores'] loop
    execute format('drop policy if exists read_authenticated on public.%I', t);
    execute format('create policy read_authenticated on public.%I for select to authenticated using (true)', t);
  end loop;
end $$;
grant select on public.tw_entities, public.tw_signals, public.tw_scores to authenticated;
grant all on public.tw_entities, public.tw_signals, public.tw_scores, public.tw_price_days to service_role;

-- Last ~130 closes per Taiwan name for the detail chart (like public.price_series for the US).
-- Overwritten every run; not a history table. Safe to re-run.
create table if not exists public.tw_price_series (
  ticker     text primary key,
  updated_at timestamptz not null default now(),
  series     jsonb not null           -- [["2026-10-14", 612.5, 25865548], ...]  day, close, volume in shares (older rows: no volume)
);
alter table public.tw_price_series enable row level security;
drop policy if exists read_authenticated on public.tw_price_series;
create policy read_authenticated on public.tw_price_series for select to authenticated using (true);
grant select on public.tw_price_series to authenticated;
grant all on public.tw_price_series to service_role;

-- Report card for the Taiwan board (benchmark = TWSE weighted index; spy_ret holds the index return)
create table if not exists public.tw_report_card (as_of date not null, horizon int not null, n int, avg_ret numeric, spy_ret numeric, excess numeric, hit_rate numeric, best text, best_ret numeric, worst text, worst_ret numeric, exit_day date, top10_ret numeric, board_ret numeric, edge_board numeric, primary key (as_of, horizon));
alter table public.tw_report_card add column if not exists rand_pct numeric;
alter table public.tw_report_card add column if not exists rand_p95 numeric;
alter table public.tw_report_card enable row level security;
drop policy if exists read_authenticated on public.tw_report_card;
create policy read_authenticated on public.tw_report_card for select to authenticated using (true);
grant select on public.tw_report_card to authenticated;
grant all on public.tw_report_card to service_role;


-- Big-money signals (institutional flows, director pledging). Run after the section above; safe to re-run.
create table if not exists public.tw_inst_days (day date primary key, bars jsonb not null);
alter table public.tw_inst_days enable row level security;
grant all on public.tw_inst_days to service_role;
alter table public.tw_signals add column if not exists inst_5d numeric;
alter table public.tw_signals add column if not exists inst_20d numeric;
alter table public.tw_signals add column if not exists foreign_20d numeric;
alter table public.tw_signals add column if not exists trust_20d numeric;
alter table public.tw_signals add column if not exists pledge_ratio numeric;
alter table public.tw_signals add column if not exists ps numeric;
alter table public.tw_signals add column if not exists rel_val numeric;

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

create or replace view public.tw_latest_board with (security_invoker = true) as
select
  s.as_of, s.ticker, e.name, e.sector, e.exchange,
  s.board, s.rank, s.score, s.growth, s.validated, s.accessibility, s.attention, s.flags,
  g.price, g.mkt_cap, g.dollar_vol, g.ret_1m, g.ret_3m, g.ret_6m, g.rs_6m, g.dist_high,
  g.rev_yoy, g.rev_cum_yoy, g.rev_streak, g.ym,
  prev.score as score_7d, prev.rank as rank_7d,
  g.inst_5d, g.inst_20d, g.foreign_20d, g.trust_20d, g.pledge_ratio,
  g.rev_3m_yoy, g.rev_prev_3m_yoy, g.rev_accel, g.revenue_months, g.revenue_streak_months,
  g.revenue_as_of, g.revenue_observed_at, g.revenue_history_status, g.scoring_version,
  g.ps, g.rel_val
from public.tw_scores s
join public.tw_entities e on e.ticker = s.ticker
left join public.tw_signals g on g.ticker = s.ticker and g.as_of = s.as_of
left join lateral (
  select p.score, p.rank from public.tw_scores p
  where p.ticker = s.ticker and p.as_of <= s.as_of - 7
    and exists (select 1 from public.tw_signals pg where pg.ticker = p.ticker
                and pg.as_of = p.as_of and pg.scoring_version = g.scoring_version)
  order by p.as_of desc limit 1
) prev on true
where s.as_of = (select max(as_of) from public.tw_scores)
  and s.as_of >= current_date - 14
  and exists (select 1 from public.tw_signals x where x.as_of = s.as_of);

grant select on public.tw_latest_board to authenticated;

-- 連續在榜天數與離榜原因: how long each name has been on the main board, and why it left (display only, never a score input).
-- Computed from the saved daily scores, so all existing history counts and no crawler run is needed. Safe to re-run.
-- The gate numbers repeat crawler/config.py and TW_CFG in crawler/tw.py; tests/test_tenure.py fails when they differ.
create or replace view public.tw_board_tenure with (security_invoker = true) as
with days as (            -- one row per main-board day; days saved before the 150-name limit are not comparable
  select as_of, row_number() over (order by as_of) as n, min(score) as cut
  from public.tw_scores where board = 'tw_main' group by as_of having count(*) <= 150
), last_day as (select as_of, n from days order by n desc limit 1),
listed as (               -- consecutive board days of one ticker share the same grp
  select s.ticker, d.n, d.as_of, d.n - row_number() over (partition by s.ticker order by d.n) as grp
  from public.tw_scores s join days d on d.as_of = s.as_of where s.board = 'tw_main'
), runs as (
  select ticker, min(n) as n0, max(n) as n1, min(as_of) as since, max(as_of) as last_on, count(*)::int as days from listed group by ticker, grp
), latest as (select distinct on (ticker) * from runs order by ticker, n1 desc),
recent as (select l.ticker, count(*)::int as days_20 from listed l, last_day z where l.n > z.n - 20 group by l.ticker)
select z.as_of, r.ticker, r.n1 = z.n as on_board, r.days, r.since, r.n0 = 1 as capped, coalesce(q.days_20, 0) as days_20, r.last_on,
  o.as_of as left_on, (z.n - r.n1)::int as days_off, p.rank as last_rank, p.score as last_score, c.score as left_score,
  case when r.n1 = z.n then null
    when c.ticker is null then 'no_data'
    when c.flags && array['stale_revenue','revenue_history_short'] then 'data'
    when g.price < 10 then 'price'
    when g.dollar_vol < 9600000 then 'volume'
    when g.mkt_cap < 1600000000 then 'cap_low'
    when g.mkt_cap > 320000000000 then 'cap_high'
    when c.score > o.cut then 'other'
    when p.score - c.score >= o.cut - b.cut and p.score > c.score then 'score'
    else 'outranked' end as reason,
  w.driver
from latest r cross join last_day z
left join recent q on q.ticker = r.ticker
join public.tw_scores p on p.ticker = r.ticker and p.as_of = r.last_on
join days b on b.n = r.n1
left join days o on o.n = r.n1 + 1
left join public.tw_scores c on c.ticker = r.ticker and c.as_of = o.as_of
left join public.tw_signals g on g.ticker = r.ticker and g.as_of = o.as_of
left join lateral (       -- the part of the score formula that pulled the score down most (log terms, floor 2, crowd weight 0.6)
  select v.k as driver from (values
    ('growth',        ln(greatest(p.growth, 2) / greatest(c.growth, 2)) / 3),
    ('validated',     ln(greatest(p.validated, 2) / greatest(c.validated, 2)) / 3),
    ('accessibility', ln(greatest(p.accessibility, 2) / greatest(c.accessibility, 2)) / 3),
    ('attention',     ln((1 - 0.6 * p.attention / 100) / (1 - 0.6 * c.attention / 100)))) as v(k, fall)
  where v.fall > 0 and p.score > c.score order by v.fall desc limit 1
) w on true
where r.n1 >= z.n - 10;   -- on the board now, or left within the last 10 board days

revoke all on public.tw_board_tenure from public, anon, authenticated;
grant select on public.tw_board_tenure to authenticated, service_role;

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
