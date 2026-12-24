-- Taiwan crawl moves to 09:15 Taipei, Tue-Sat (01:15 UTC). The TWSE open data shows a session the next morning,
-- so each run adds the previous session (Friday's on Saturday). Replaces the 15:45 job of the same name.
select cron.schedule('dispatch-tw-crawl', '15 1 * * 2-6',
  $job$select public.dispatch_workflow('tw-crawl.yml', '{"from_cron": "true"}'::jsonb)$job$);
