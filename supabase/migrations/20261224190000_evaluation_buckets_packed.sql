-- Evaluations over long periods load faster (2026-12-24). Results are identical.
--
-- evaluation_task_buckets() returns one row per group; the API returns at most 1,000 rows per request and runs the
-- whole query again for every page, so a busy year took about 220 requests. This returns the same rows, in the same
-- order, as one compact value per request:
--   {"<worker>": {"<day>": [[task_type, status, rating, followup_rating, followup_stars, on_time, tasks, stars, starred], …]}}
-- Additive: evaluation_task_buckets() stays (the app version before this one uses it). Safe to re-run. Rollback: end of file.

BEGIN;

CREATE OR REPLACE FUNCTION public.evaluation_task_buckets_packed(p_from timestamptz, p_to timestamptz)
RETURNS json
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(json_object_agg(w.worker_id, w.days ORDER BY w.first), '{}'::json) FROM (
    SELECT d.worker_id, json_object_agg(d.day, d.groups ORDER BY d.first) AS days, min(d.first) AS first FROM (
      SELECT b.worker_id, b.day, min(b.n) AS first,
             json_agg(json_build_array(b.task_type, b.status, b.rating, b.followup_rating, b.followup_stars, b.on_time, b.tasks, b.stars, b.starred) ORDER BY b.n) AS groups
      FROM public.evaluation_task_buckets(p_from, p_to) WITH ORDINALITY
        AS b (worker_id, day, task_type, status, rating, followup_rating, followup_stars, on_time, tasks, stars, starred, n)
      GROUP BY b.worker_id, b.day
    ) d GROUP BY d.worker_id
  ) w;
$$;
REVOKE ALL ON FUNCTION public.evaluation_task_buckets_packed(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.evaluation_task_buckets_packed(timestamptz, timestamptz) TO service_role;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261224190000', 'evaluation_buckets_packed') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback:
--   BEGIN;
--   DROP FUNCTION public.evaluation_task_buckets_packed(timestamptz, timestamptz);
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261224190000';
--   COMMIT;
