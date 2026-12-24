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
