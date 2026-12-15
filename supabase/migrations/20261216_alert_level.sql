-- 市場情緒提醒：user_alerts 增加 metric = 'level'（讀數），ticker 用 ^VIX／^TWVIX／^FNG。
-- 可重複執行。已存在的「分數」「排名」提醒不受影響。
alter table public.user_alerts drop constraint if exists user_alerts_metric_check;
alter table public.user_alerts add constraint user_alerts_metric_check check (metric in ('score','rank','level'));
