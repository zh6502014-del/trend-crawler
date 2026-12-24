-- Report card: compare the top-20 list with 1,000 blind picks of the same size from the same day's main board.
-- rand_pct = share of blind picks the list beat (0.5 = no better than chance); rand_p95 = 95th percentile of blind picks.
-- Filled by the crawler on its next run (recomputed for the last 150 days). Safe to re-run.
alter table public.report_card    add column if not exists rand_pct numeric;
alter table public.report_card    add column if not exists rand_p95 numeric;
alter table public.tw_report_card add column if not exists rand_pct numeric;
alter table public.tw_report_card add column if not exists rand_p95 numeric;
