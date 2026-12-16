-- System monitoring for the Developer dashboard (2026-12-16).
--
-- 1. public.developer_system_metrics(): one read-only snapshot (database size and largest tables,
--    connections, cache hit ratio, Storage per bucket, pg_cron jobs and their last runs, maintenance
--    and backup runs, GPS retention state, open trips). service_role only: the app checks the
--    Developer role before calling it.
-- 2. public.system_metric_snapshots + daily job `suc-metric-snapshot`: one row per day (database and
--    Storage bytes, per-table bytes) so growth can be shown over time. Kept 400 days.
-- 3. public.record_backup_run(): lets the backup tools (local agent, GitHub workflow) log a verified
--    or failed run into public.maintenance_job_runs without a general INSERT grant.
--
-- Additive only: no existing table or data is changed.

CREATE TABLE IF NOT EXISTS public.system_metric_snapshots (
  taken_on date PRIMARY KEY,
  taken_at timestamptz NOT NULL DEFAULT now(),
  database_bytes bigint NOT NULL,
  storage_bytes bigint NOT NULL,
  storage_objects bigint NOT NULL,
  tables jsonb NOT NULL DEFAULT '{}'::jsonb
);
ALTER TABLE public.system_metric_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_metric_snapshots FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.system_metric_snapshots FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.system_metric_snapshots TO service_role;

CREATE OR REPLACE FUNCTION public.record_system_snapshot()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.system_metric_snapshots (taken_on, taken_at, database_bytes, storage_bytes, storage_objects, tables)
  SELECT (now() AT TIME ZONE 'Asia/Riyadh')::date, now(),
         pg_database_size(current_database()),
         coalesce((SELECT sum((o.metadata->>'size')::bigint) FROM storage.objects o), 0),
         (SELECT count(*) FROM storage.objects),
         coalesce((SELECT jsonb_object_agg(c.relname, pg_total_relation_size(c.oid))
                   FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                   WHERE n.nspname = 'public' AND c.relkind = 'r'), '{}'::jsonb)
  ON CONFLICT (taken_on) DO UPDATE
    SET taken_at = excluded.taken_at, database_bytes = excluded.database_bytes,
        storage_bytes = excluded.storage_bytes, storage_objects = excluded.storage_objects, tables = excluded.tables;
  DELETE FROM public.system_metric_snapshots WHERE taken_on < (now() AT TIME ZONE 'Asia/Riyadh')::date - 400;
END;
$$;
REVOKE ALL ON FUNCTION public.record_system_snapshot() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_system_snapshot() TO service_role;

SELECT cron.schedule('suc-metric-snapshot', '5 0 * * *', 'SELECT public.record_system_snapshot()');

CREATE OR REPLACE FUNCTION public.record_backup_run(p_job text, p_status text, p_started_at timestamptz, p_details jsonb, p_error text DEFAULT NULL)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE v_id bigint;
BEGIN
  IF p_job NOT IN ('backup-local', 'backup-github') THEN RAISE EXCEPTION 'unknown backup job %', p_job USING ERRCODE = '22023'; END IF;
  IF p_status NOT IN ('succeeded', 'failed') THEN RAISE EXCEPTION 'invalid status %', p_status USING ERRCODE = '22023'; END IF;
  INSERT INTO public.maintenance_job_runs (job, started_at, finished_at, status, details, error)
  VALUES (p_job, coalesce(p_started_at, now()), now(), p_status, coalesce(p_details, '{}'::jsonb), left(p_error, 2000))
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.record_backup_run(text, text, timestamptz, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_backup_run(text, text, timestamptz, jsonb, text) TO service_role;

CREATE OR REPLACE FUNCTION public.developer_system_metrics()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
    'measured_at', now(),
    'database_bytes', pg_database_size(current_database()),
    'tables', (
      SELECT coalesce(jsonb_agg(t ORDER BY t.total_bytes DESC), '[]'::jsonb) FROM (
        SELECT c.relname AS name, pg_total_relation_size(c.oid) AS total_bytes,
               greatest(c.reltuples, 0)::bigint AS estimated_rows
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r'
        ORDER BY pg_total_relation_size(c.oid) DESC LIMIT 12) t),
    'connections', (
      SELECT jsonb_build_object(
        'total', count(*),
        'active', count(*) FILTER (WHERE state = 'active'),
        'idle', count(*) FILTER (WHERE state = 'idle'),
        'idle_in_transaction', count(*) FILTER (WHERE state LIKE 'idle in transaction%'),
        'max', current_setting('max_connections')::int)
      FROM pg_stat_activity WHERE backend_type = 'client backend'),
    'cache_hit_ratio', (
      SELECT round(sum(blks_hit)::numeric / nullif(sum(blks_hit) + sum(blks_read), 0), 4)
      FROM pg_stat_database WHERE datname = current_database()),
    'storage', (
      SELECT coalesce(jsonb_agg(b ORDER BY b.bytes DESC), '[]'::jsonb) FROM (
        SELECT bk.id AS bucket, bk.public, count(o.id) AS objects,
               coalesce(sum((o.metadata->>'size')::bigint), 0) AS bytes
        FROM storage.buckets bk LEFT JOIN storage.objects o ON o.bucket_id = bk.id
        GROUP BY bk.id, bk.public) b),
    'cron_jobs', (
      SELECT coalesce(jsonb_agg(j ORDER BY j.jobname), '[]'::jsonb) FROM (
        SELECT jb.jobname, jb.schedule, jb.active,
               lr.status AS last_status, lr.start_time AS last_start, lr.end_time AS last_end,
               left(lr.return_message, 200) AS last_message,
               (SELECT count(*) FROM cron.job_run_details d
                 WHERE d.jobid = jb.jobid AND d.status = 'failed' AND d.start_time > now() - interval '24 hours') AS failures_24h,
               (SELECT count(*) FROM cron.job_run_details d
                 WHERE d.jobid = jb.jobid AND d.start_time > now() - interval '24 hours') AS runs_24h
        FROM cron.job jb
        LEFT JOIN LATERAL (
          SELECT d.status, d.start_time, d.end_time, d.return_message FROM cron.job_run_details d
          WHERE d.jobid = jb.jobid ORDER BY d.start_time DESC LIMIT 1) lr ON true) j),
    'maintenance_runs', (
      SELECT coalesce(jsonb_agg(r ORDER BY r.job), '[]'::jsonb) FROM (
        SELECT DISTINCT ON (m.job) m.job, m.status, m.started_at, m.finished_at, m.details, left(m.error, 300) AS error,
               (SELECT max(s.finished_at) FROM public.maintenance_job_runs s WHERE s.job = m.job AND s.status = 'succeeded') AS last_success
        FROM public.maintenance_job_runs m ORDER BY m.job, m.started_at DESC) r),
    'gps', jsonb_build_object(
      'retention_days', (SELECT days FROM public.retention_settings WHERE key = 'gps_history'),
      'oldest_point', (SELECT min(recorded_at) FROM public.location_reports),
      'estimated_points', (SELECT greatest(reltuples, 0)::bigint FROM pg_class WHERE oid = 'public.location_reports'::regclass)),
    'open_trips', jsonb_build_object(
      'total', (SELECT count(*) FROM public.trips WHERE ended_at IS NULL AND started_at IS NOT NULL),
      'older_than_12h', (SELECT count(*) FROM public.trips WHERE ended_at IS NULL AND started_at < now() - interval '12 hours')),
    'growth', (
      SELECT coalesce(jsonb_agg(g ORDER BY g.taken_on), '[]'::jsonb) FROM (
        SELECT taken_on, database_bytes, storage_bytes, storage_objects FROM public.system_metric_snapshots
        WHERE taken_on > (now() AT TIME ZONE 'Asia/Riyadh')::date - 31) g)
  );
$$;
REVOKE ALL ON FUNCTION public.developer_system_metrics() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.developer_system_metrics() TO service_role;

-- First snapshot now, so growth has a starting point.
SELECT public.record_system_snapshot();
