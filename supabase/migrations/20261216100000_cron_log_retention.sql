-- pg_cron run-log retention (production audit v4, 2026-12-16).
--
-- `cron.job_run_details` gets ~1,440 rows a day from the per-minute delay monitor alone and is
-- never cleaned (4,227 rows since 2026-12-07). Its bookkeeping updates already averaged 380 ms
-- during the 2026-12-15 Disk I/O exhaustion. Keeping 7 days is enough for diagnosis (failed runs
-- are also visible in Supabase logs). This deletes pg_cron's own log only, never business data.
-- Idempotent: cron.schedule replaces a job with the same name.
-- Rollback: SELECT cron.unschedule('suc-cron-log-retention');

SELECT cron.schedule(
  'suc-cron-log-retention',
  '30 3 * * *',
  $$DELETE FROM cron.job_run_details WHERE end_time < now() - interval '7 days'$$
);
