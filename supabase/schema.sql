-- 趨勢爬蟲 / Supabase schema
-- Run once in Supabase → SQL Editor. Safe to re-run (idempotent).
--
-- Writes come ONLY from the crawler, using the service_role key (bypasses RLS).
-- The dashboard uses the anon key and can only SELECT, according to the policies at the bottom.

-- ───────────────────────── Tables ─────────────────────────

create table if not exists public.entities (
  ticker      text primary key,
  name        text,
  sector      text,
  industry    text,
  exchange    text,
  updated_at  timestamptz not null default now()
);

-- One row per ticker per trading day. This is the history you will backtest on: never delete it casually.
create table if not exists public.signals (
  ticker         text not null,
  as_of          date not null,
  price          numeric,
  mkt_cap        numeric,
  dollar_vol     numeric,      -- 20-day average dollar volume
  ret_1m         numeric,
  ret_3m         numeric,
  ret_6m         numeric,
  rs_6m          numeric,      -- 6-month return minus SPY's
  dist_high      numeric,      -- distance from 52-week high (<= 0)
  rev_yoy        numeric,
  rev_streak     integer,      -- consecutive quarters of sequential revenue growth
  gross_margin   numeric,
  analyst_count  integer,
  inst_pct       numeric,
  hn_mentions    integer,      -- Hacker News story titles in the last 30 days
  runway_months  numeric,      -- only when free cash flow is negative
  shares_out     numeric,
  primary key (ticker, as_of)
);
create index if not exists signals_asof_idx on public.signals (as_of);

create table if not exists public.scores (
  ticker         text not null,
  as_of          date not null,
  board          text not null check (board in ('main','watch')),
  rank           integer,
  score          numeric,      -- 0-100
  growth         numeric,      -- 0-100 pillar
  validated      numeric,      -- 0-100 pillar
  accessibility  numeric,      -- 0-100 pillar
  attention      numeric,      -- 0-100, HIGH = crowded (lowers the score)
  flags          text[] not null default '{}',
  primary key (ticker, as_of)
);
create index if not exists scores_asof_board_idx on public.scores (as_of, board, rank);

-- Last ~130 closes for the detail chart. Overwritten every run (not a history table).
create table if not exists public.price_series (
  ticker      text primary key,
  updated_at  timestamptz not null default now(),
  series      jsonb not null           -- [["2026-10-14", 12.34], ...]
);

-- Reg CF (Form C) offerings parsed from SEC EDGAR.
create table if not exists public.fundraises (
  accession      text primary key,
  cik            text not null,
  issuer         text,
  form_type      text,
  filed_at       date,
  deadline       date,
  target_amount  numeric,
  max_amount     numeric,
  security_type  text,
  price          numeric,
  revenue        numeric,           -- most recent fiscal year
  revenue_prior  numeric,
  net_income     numeric,
  net_income_prior numeric,
  total_assets   numeric,
  cash           numeric,
  debt           numeric,
  employees      integer,
  website        text,
  portal         text,              -- funding portal / intermediary
  filing_url     text,
  first_seen     timestamptz not null default now()
);
create index if not exists fundraises_filed_idx on public.fundraises (filed_at desc);
create index if not exists fundraises_cik_idx on public.fundraises (cik, filed_at desc);

-- Heartbeat of the crawler. The dashboard reads the newest row to show data freshness.
create table if not exists public.crawl_runs (
  id           bigint generated always as identity primary key,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  status       text not null default 'running' check (status in ('running','ok','partial','failed')),
  as_of        date,
  stats        jsonb,
  errors       jsonb
);
create index if not exists crawl_runs_started_idx on public.crawl_runs (started_at desc);

-- Crawler-only cache so slow per-ticker calls are refreshed weekly instead of daily. No policies = invisible to the browser.
create table if not exists public.fundamentals_cache (
  ticker      text primary key,
  fetched_at  timestamptz not null default now(),
  data        jsonb not null
);

-- Crawler-only cache of daily closes/volumes (one row per trading day), so each run fetches only the days it is missing.
create table if not exists public.price_days (
  day   date primary key,
  bars  jsonb not null
);

-- ───────────────────────── Views ─────────────────────────

-- Newest filing per issuer.
create or replace view public.latest_fundraises with (security_invoker = true) as
select distinct on (cik) *
from public.fundraises
order by cik, filed_at desc, first_seen desc;

-- ───────────────────────── Row Level Security ─────────────────────────

alter table public.entities           enable row level security;
alter table public.signals            enable row level security;
alter table public.scores             enable row level security;
alter table public.price_series       enable row level security;
alter table public.fundraises         enable row level security;
alter table public.crawl_runs         enable row level security;
alter table public.fundamentals_cache enable row level security;
alter table public.price_days         enable row level security;

-- Start clean so re-running this file never stacks duplicate policies.
do $$
declare t text;
begin
  foreach t in array array['entities','signals','scores','price_series','fundraises','crawl_runs'] loop
    execute format('drop policy if exists read_authenticated on public.%I', t);
    execute format('drop policy if exists read_public on public.%I', t);
  end loop;
end $$;

-- ── OPTION A (default): private. Only signed-in users can read. ──
-- Pair with docs/config.js → REQUIRE_LOGIN: true, and in Supabase → Authentication → turn OFF
-- "Allow new users to sign up", then invite yourself (Authentication → Users → Add user).
do $$
declare t text;
begin
  foreach t in array array['entities','signals','scores','price_series','fundraises','crawl_runs'] loop
    execute format('create policy read_authenticated on public.%I for select to authenticated using (true)', t);
  end loop;
end $$;

-- ── OPTION B: public read (anyone with the page URL can read the data). ──
-- To switch: comment out the Option A block, uncomment this one, re-run the whole file, and set REQUIRE_LOGIN: false.
-- Think twice: the numbers are derived from Stooq price data, whose terms are written for personal use.
--
-- do $$
-- declare t text;
-- begin
--   foreach t in array array['entities','signals','scores','price_series','fundraises','crawl_runs'] loop
--     execute format('create policy read_public on public.%I for select to anon, authenticated using (true)', t);
--   end loop;
-- end $$;

-- Explicit grants. Newer Supabase projects may not auto-grant table access to the API roles,
-- so spell it out (harmless where it is already granted). RLS above still decides who sees which rows.
grant usage on schema public to anon, authenticated, service_role;
grant select on public.entities, public.signals, public.scores, public.price_series,
                public.fundraises, public.crawl_runs, public.latest_fundraises
  to anon, authenticated;
grant all on all tables in schema public to service_role;
grant usage, select on all sequences in schema public to service_role;

-- ── Big-money layer (Form 4 insider trades, 13D/13G holders) ──
create table if not exists public.insider_trades (accession text not null, line int not null, ticker text not null, cik text, filed_at date not null, tx_date date, owner text, title text, is_officer boolean, is_director boolean, is_ten_pct boolean, code text, shares numeric, price numeric, value numeric, primary key (accession, line));
create table if not exists public.holder_filings (accession text primary key, ticker text not null, cik text, filed_at date not null, form_type text, holder text, shares numeric, pct numeric);
create table if not exists public.smart_seen (accession text primary key, filed_at date not null);
create table if not exists public.smart_money (ticker text primary key, as_of date, updated_at timestamptz, score numeric default 0, tags jsonb default '[]'::jsonb, buyers_30d int, buy_value_30d numeric, officer_buyers_30d int, sellers_30d int, sell_value_30d numeric, n_13d_90d int, n_13g_90d int, detail jsonb);
create index if not exists insider_trades_ticker on public.insider_trades (ticker, filed_at desc);
create index if not exists holder_filings_ticker on public.holder_filings (ticker, filed_at desc);
alter table public.insider_trades enable row level security;
alter table public.holder_filings enable row level security;
alter table public.smart_seen enable row level security;
alter table public.smart_money enable row level security;
drop policy if exists read_authenticated on public.insider_trades;
create policy read_authenticated on public.insider_trades for select to authenticated using (true);
drop policy if exists read_authenticated on public.holder_filings;
create policy read_authenticated on public.holder_filings for select to authenticated using (true);
drop policy if exists read_authenticated on public.smart_money;
create policy read_authenticated on public.smart_money for select to authenticated using (true);
grant select on public.insider_trades, public.holder_filings, public.smart_money to authenticated;
grant all on public.insider_trades, public.holder_filings, public.smart_seen, public.smart_money to service_role;

-- Daily smart-money snapshots (same as migrations/20261128_smart_money_history.sql)
create table if not exists public.smart_money_history (
  as_of date not null,
  ticker text not null,
  score numeric default 0,
  tags jsonb default '[]'::jsonb,
  buyers_30d int, buy_value_30d numeric, officer_buyers_30d int,
  sellers_30d int, sell_value_30d numeric,
  n_13d_90d int, n_13g_90d int,
  primary key (as_of, ticker)
);
alter table public.smart_money_history enable row level security;
revoke all on public.smart_money_history from anon, authenticated;
grant all on public.smart_money_history to service_role;

-- ── Report card (how past top-20 lists did vs SPY) ──
create table if not exists public.report_card (as_of date not null, horizon int not null, n int, avg_ret numeric, spy_ret numeric, excess numeric, hit_rate numeric, best text, best_ret numeric, worst text, worst_ret numeric, exit_day date, primary key (as_of, horizon));
alter table public.report_card add column if not exists top10_ret numeric;
alter table public.report_card add column if not exists board_ret numeric;
alter table public.report_card add column if not exists edge_board numeric;
alter table public.report_card add column if not exists rand_pct numeric;
alter table public.report_card add column if not exists rand_p95 numeric;
alter table public.report_card enable row level security;
drop policy if exists read_authenticated on public.report_card;
create policy read_authenticated on public.report_card for select to authenticated using (true);
grant select on public.report_card to authenticated;
grant all on public.report_card to service_role;

-- Report card by score bucket: for each list date, horizon and score bucket of the main board, the equal-weight
-- return of its names versus the benchmark (SPY for the US, the TWSE weighted index for Taiwan).
-- Recomputed by the crawler every run (upsert). Safe to re-run.
create table if not exists public.score_bucket_card (
  market     text not null check (market in ('us', 'tw')),
  as_of      date not null,
  horizon    int  not null,
  bucket     text not null,
  n          int  not null,
  avg_ret    numeric,
  bench_ret  numeric,
  hit_rate   numeric,
  primary key (market, as_of, horizon, bucket)
);
alter table public.score_bucket_card enable row level security;
drop policy if exists read_authenticated on public.score_bucket_card;
create policy read_authenticated on public.score_bucket_card for select to authenticated using (true);
grant select on public.score_bucket_card to authenticated;
grant all on public.score_bucket_card to service_role;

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

-- ── Personal watchlist + notes (each signed-in user sees only their own rows) ──
-- Private research cards. Distinct from user_watch; existing notes are untouched.
create table if not exists public.research_cards (
  user_id uuid not null default auth.uid(),
  market text not null check (market in ('us', 'tw')),
  ticker text not null check (length(ticker) between 1 and 30),
  thesis text not null default '' check (length(thesis) <= 4000),
  moat text not null default '' check (length(moat) <= 4000),
  variant text not null default '' check (length(variant) <= 4000),
  evidence text not null default '' check (length(evidence) <= 8000),
  counter_evidence text not null default '' check (length(counter_evidence) <= 8000),
  invalidation text not null default '' check (length(invalidation) <= 4000),
  next_step text not null default '' check (length(next_step) <= 4000),
  review_on date,
  status text not null default 'researching' check (status in ('researching', 'watching', 'rejected')),
  updated_at timestamptz not null default now(),
  primary key (user_id, market, ticker)
);
alter table public.research_cards enable row level security;
drop policy if exists own_rows on public.research_cards;
create policy own_rows on public.research_cards for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.research_cards from anon;
grant select, insert, update, delete on public.research_cards to authenticated;

create table if not exists public.user_watch (user_id uuid not null default auth.uid(), ticker text not null, note text default '', updated_at timestamptz default now(), primary key (user_id, ticker));
alter table public.user_watch enable row level security;
drop policy if exists own_rows on public.user_watch;
create policy own_rows on public.user_watch for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.user_watch to authenticated;

-- ── Reg CF progress updates (Form C-U) ──
create table if not exists public.fundraise_updates (accession text primary key, cik text not null, form_type text, filed_at date, raised numeric, raw jsonb);
create index if not exists fundraise_updates_cik on public.fundraise_updates (cik, filed_at desc);
alter table public.fundraise_updates enable row level security;
drop policy if exists read_authenticated on public.fundraise_updates;
create policy read_authenticated on public.fundraise_updates for select to authenticated using (true);
grant select on public.fundraise_updates to authenticated;
grant all on public.fundraise_updates to service_role;

-- ── LINE alerts: "提醒 NRXS 分數>70". One-shot; the daily digest fires and disarms them. Only the owner's bot (service role) touches it. ──
create table if not exists public.user_alerts (id bigint generated always as identity primary key, user_id uuid not null, ticker text not null, metric text not null check (metric in ('score','rank','level')), op text not null check (op in ('>','>=','<','<=')), value numeric not null, created_at timestamptz default now(), fired_at timestamptz);
alter table public.user_alerts enable row level security;
drop policy if exists own_rows on public.user_alerts;
create policy own_rows on public.user_alerts for all to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.user_alerts to authenticated;
grant all on public.user_alerts to service_role;

-- ── 市場情緒分頁（同 migrations/20261215_macro_series.sql）──
create table if not exists public.macro_series (
  series_id text not null,
  as_of     date not null,
  value     double precision not null,
  label     text,
  primary key (series_id, as_of)
);
alter table public.macro_series enable row level security;
drop policy if exists read_authenticated on public.macro_series;
create policy read_authenticated on public.macro_series for select to authenticated using (true);
grant select on public.macro_series to authenticated;
grant all on public.macro_series to service_role;
create table if not exists public.macro_status (
  series_id     text primary key,
  source        text,
  latest_as_of  date,
  last_ok_at    timestamptz,
  last_error    text,
  updated_at    timestamptz not null default now()
);
alter table public.macro_status enable row level security;
drop policy if exists read_authenticated on public.macro_status;
create policy read_authenticated on public.macro_status for select to authenticated using (true);
grant select on public.macro_status to authenticated;
grant all on public.macro_status to service_role;

-- ── 市場情緒提醒（同 migrations/20261216_alert_level.sql）：舊資料庫的 user_alerts 要放行 metric = 'level'
alter table public.user_alerts drop constraint if exists user_alerts_metric_check;
alter table public.user_alerts add constraint user_alerts_metric_check check (metric in ('score','rank','level'));

-- 連續在榜天數與離榜原因: how long each name has been on the main board, and why it left (display only, never a score input).
-- Computed from the saved daily scores, so all existing history counts and no crawler run is needed. Safe to re-run.
-- The gate numbers repeat crawler/config.py and TW_CFG in crawler/tw.py; tests/test_tenure.py fails when they differ.
create or replace view public.board_tenure with (security_invoker = true) as
with days as (            -- one row per main-board day; days saved before the 150-name limit are not comparable
  select as_of, row_number() over (order by as_of) as n, min(score) as cut
  from public.scores where board = 'main' group by as_of having count(*) <= 150
), last_day as (select as_of, n from days order by n desc limit 1),
listed as (               -- consecutive board days of one ticker share the same grp
  select s.ticker, d.n, d.as_of, d.n - row_number() over (partition by s.ticker order by d.n) as grp
  from public.scores s join days d on d.as_of = s.as_of where s.board = 'main'
), runs as (
  select ticker, min(n) as n0, max(n) as n1, min(as_of) as since, max(as_of) as last_on, count(*)::int as days from listed group by ticker, grp
), latest as (select distinct on (ticker) * from runs order by ticker, n1 desc),
recent as (select l.ticker, count(*)::int as days_20 from listed l, last_day z where l.n > z.n - 20 group by l.ticker)
select z.as_of, r.ticker, r.n1 = z.n as on_board, r.days, r.since, r.n0 = 1 as capped, coalesce(q.days_20, 0) as days_20, r.last_on,
  o.as_of as left_on, (z.n - r.n1)::int as days_off, p.rank as last_rank, p.score as last_score, c.score as left_score,
  case when r.n1 = z.n then null
    when c.ticker is null then 'no_data'
    when c.flags && array['data_thin'] then 'data'
    when g.price < 1 then 'price'
    when g.dollar_vol < 300000 then 'volume'
    when g.mkt_cap < 50000000 then 'cap_low'
    when g.mkt_cap > 10000000000 then 'cap_high'
    when c.score > o.cut then 'other'
    when p.score - c.score >= o.cut - b.cut and p.score > c.score then 'score'
    else 'outranked' end as reason,
  w.driver
from latest r cross join last_day z
left join recent q on q.ticker = r.ticker
join public.scores p on p.ticker = r.ticker and p.as_of = r.last_on
join days b on b.n = r.n1
left join days o on o.n = r.n1 + 1
left join public.scores c on c.ticker = r.ticker and c.as_of = o.as_of
left join public.signals g on g.ticker = r.ticker and g.as_of = o.as_of
left join lateral (       -- the part of the score formula that pulled the score down most (log terms, floor 2, crowd weight 0.6)
  select v.k as driver from (values
    ('growth',        ln(greatest(p.growth, 2) / greatest(c.growth, 2)) / 3),
    ('validated',     ln(greatest(p.validated, 2) / greatest(c.validated, 2)) / 3),
    ('accessibility', ln(greatest(p.accessibility, 2) / greatest(c.accessibility, 2)) / 3),
    ('attention',     ln((1 - 0.6 * p.attention / 100) / (1 - 0.6 * c.attention / 100)))) as v(k, fall)
  where v.fall > 0 and p.score > c.score order by v.fall desc limit 1
) w on true
where r.n1 >= z.n - 10;   -- on the board now, or left within the last 10 board days

revoke all on public.board_tenure from public, anon, authenticated;
grant select on public.board_tenure to authenticated, service_role;

-- Existing installations: run this whole file once before deploying the new crawler.
-- Existing history and read policies are preserved. The board becomes visible after
-- the first complete publication by the new crawler; legacy batches are not certified.
begin;

create table if not exists public.price_days (
  day date primary key,
  bars jsonb not null,
  format text not null default 'massive_raw_v1'
);
alter table public.price_days add column if not exists format text not null default 'legacy_adjusted';

create table if not exists public.attention_cache (
  ticker text primary key,
  query text not null,
  window_days integer not null,
  mentions integer not null check (mentions >= 0),
  fetched_at timestamptz not null
);

create table if not exists public.publication_batches (
  id uuid primary key,
  as_of date not null,
  row_count integer not null check (row_count > 0),
  status text not null default 'staging' check (status in ('staging', 'published')),
  metadata jsonb not null default '{}',
  created_at timestamptz not null default now(),
  published_at timestamptz
);
create index if not exists publication_latest_idx
  on public.publication_batches (as_of desc, published_at desc) where status = 'published';

create table if not exists public.publication_rows (
  batch_id uuid not null references public.publication_batches(id) on delete cascade,
  ticker text not null,
  entity jsonb not null,
  signal jsonb not null,
  score jsonb not null,
  prices jsonb,
  primary key (batch_id, ticker)
);

alter table public.signals add column if not exists quarters integer;
alter table public.signals add column if not exists profit_margin numeric;
alter table public.signals add column if not exists debt_to_equity numeric;
alter table public.signals add column if not exists dilution numeric;
alter table public.signals add column if not exists fundamentals_fetched_at timestamptz;
alter table public.signals add column if not exists fundamentals_age_days integer;
alter table public.signals add column if not exists fundamentals_source text;
alter table public.signals add column if not exists price_source text;
alter table public.signals add column if not exists hn_fetched_at timestamptz;
alter table public.scores add column if not exists batch_id uuid references public.publication_batches(id);

alter table public.price_days enable row level security;
alter table public.attention_cache enable row level security;
alter table public.publication_batches enable row level security;
alter table public.publication_rows enable row level security;
revoke all on public.price_days, public.attention_cache, public.publication_rows from anon, authenticated;
grant all on public.price_days, public.attention_cache, public.publication_batches, public.publication_rows to service_role;
grant select on public.publication_batches to anon, authenticated;
drop policy if exists read_published_authenticated on public.publication_batches;
create policy read_published_authenticated on public.publication_batches
  for select to authenticated using (status = 'published');
-- Match the existing project's public/private choice; never turn public reads on by default.
drop policy if exists read_published_public on public.publication_batches;
do $$
begin
  if exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'scores'
             and policyname = 'read_public') then
    create policy read_published_public on public.publication_batches
      for select to anon using (status = 'published');
  end if;
end $$;

create or replace function public.publish_public_batch(p_batch_id uuid)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  b public.publication_batches;
  actual integer;
begin
  -- Serialize publications, including two runs for the same date.
  perform pg_catalog.pg_advisory_xact_lock(72683211);
  select * into b from public.publication_batches where id = p_batch_id for update;
  if not found then raise exception 'Unknown publication batch'; end if;
  if b.status = 'published' then return b.row_count; end if;
  select count(*) into actual from public.publication_rows where batch_id = p_batch_id;
  if actual <> b.row_count then raise exception 'Incomplete batch: expected %, got %', b.row_count, actual; end if;
  if exists (
    select 1 from public.publication_rows r where r.batch_id = p_batch_id and (
      r.entity->>'ticker' is distinct from r.ticker or
      r.signal->>'ticker' is distinct from r.ticker or
      r.score->>'ticker' is distinct from r.ticker or
      (r.signal->>'as_of')::date is distinct from b.as_of or
      (r.score->>'as_of')::date is distinct from b.as_of or
      (r.score->>'batch_id')::uuid is distinct from b.id or
      (r.prices is not null and r.prices->>'ticker' is distinct from r.ticker)
    )
  ) then raise exception 'Batch payload identifiers do not match'; end if;
  if exists (
    select 1 from public.publication_rows where batch_id = p_batch_id
    group by score->>'board', score->>'rank' having count(*) > 1
  ) then raise exception 'Duplicate rank in batch'; end if;
  if exists (
    select 1 from public.publication_batches where status = 'published' and as_of = b.as_of
    and created_at > b.created_at
  ) then raise exception 'A newer batch for this date is already published'; end if;
  if b.as_of < (select max(as_of) from public.publication_batches where status = 'published') then
    raise exception 'Price date is older than the current published board';
  end if;

  insert into public.entities
    select e.* from public.publication_rows r
    cross join lateral pg_catalog.jsonb_populate_record(null::public.entities, r.entity) e
    where r.batch_id = p_batch_id
    on conflict (ticker) do update set name = excluded.name, sector = excluded.sector,
      industry = excluded.industry, exchange = excluded.exchange, updated_at = excluded.updated_at;

  -- Same-day reruns replace the entire cohort, including names no longer qualifying.
  -- All deletes, inserts and the publication marker share this one transaction.
  delete from public.scores where as_of = b.as_of;
  delete from public.signals where as_of = b.as_of;
  insert into public.signals
    select s.* from public.publication_rows r
    cross join lateral pg_catalog.jsonb_populate_record(null::public.signals, r.signal) s
    where r.batch_id = p_batch_id;
  insert into public.scores
    select s.* from public.publication_rows r
    cross join lateral pg_catalog.jsonb_populate_record(null::public.scores, r.score) s
    where r.batch_id = p_batch_id;
  insert into public.price_series
    select p.* from public.publication_rows r
    cross join lateral pg_catalog.jsonb_populate_record(null::public.price_series, r.prices) p
    where r.batch_id = p_batch_id and r.prices is not null
    on conflict (ticker) do update set series = excluded.series, updated_at = excluded.updated_at;
  update public.publication_batches set status = 'published', published_at = clock_timestamp() where id = b.id;
  delete from public.publication_rows where batch_id = b.id;
  delete from public.publication_batches where status = 'staging' and created_at < now() - interval '7 days';
  return actual;
end $$;
revoke all on function public.publish_public_batch(uuid) from public, anon, authenticated;
grant execute on function public.publish_public_batch(uuid) to service_role;

create or replace view public.latest_board with (security_invoker = true) as
select
  s.as_of, s.ticker, e.name, e.sector, e.industry,
  s.board, s.rank, s.score, s.growth, s.validated, s.accessibility, s.attention, s.flags,
  g.price, g.mkt_cap, g.dollar_vol, g.ret_1m, g.ret_3m, g.ret_6m, g.rs_6m, g.dist_high,
  g.rev_yoy, g.rev_streak, g.gross_margin, g.analyst_count, g.inst_pct, g.hn_mentions, g.runway_months,
  prev.score as score_7d, prev.rank as rank_7d,
  s.batch_id, b.published_at, b.metadata->>'scoring_version' as scoring_version,
  g.fundamentals_fetched_at, g.fundamentals_age_days, g.fundamentals_source, g.price_source, g.hn_fetched_at, g.profit_margin
from public.scores s
join public.publication_batches b on b.id = s.batch_id
join public.entities e on e.ticker = s.ticker
left join public.signals g on g.ticker = s.ticker and g.as_of = s.as_of
left join lateral (
  select p.score, p.rank from public.scores p
  where p.ticker = s.ticker and p.as_of <= s.as_of - 7
  order by p.as_of desc limit 1
) prev on true
where s.batch_id = (select id from public.publication_batches where status = 'published'
                    order by as_of desc, published_at desc, id desc limit 1);

grant select on public.latest_board to anon, authenticated;

commit;
