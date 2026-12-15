-- 市場情緒分頁：恐慌指數、黃金、匯率、全球主要股市指數的每日收盤序列。
-- 一列 = 一個序列的一天。爬蟲（crawler/macro.py）每天重抓近三年再 upsert，可重複執行。
create table if not exists public.macro_series (
  series_id text not null,                 -- vix, tw_vix, crypto_fng, gold_usd, usdtwd, gold_twd_qian, idx_us ...
  as_of     date not null,
  value     double precision not null,
  label     text,                          -- 來源附帶的分類文字（例如加密貨幣恐慌貪婪的 Fear / Greed）
  primary key (series_id, as_of)
);
alter table public.macro_series enable row level security;
drop policy if exists read_authenticated on public.macro_series;
create policy read_authenticated on public.macro_series for select to authenticated using (true);
grant select on public.macro_series to authenticated;
grant all on public.macro_series to service_role;

-- 每個序列最近一次抓取的結果，讓前台能顯示「哪個來源壞了」。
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
