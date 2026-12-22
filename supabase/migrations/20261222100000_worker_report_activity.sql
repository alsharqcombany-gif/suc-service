-- Worker evaluation directory (UI review 2026-12-22): besides the counts, the date of each worker's latest
-- submitted task and latest Follow-up decision, so the directory can show them and order workers by recency.
-- Read-only, additive: a new function next to worker_report_counts (which stays for deployed versions).
-- Served by worker_work_reports_worker_idx (worker_id, created_at DESC).
--
-- Rollback:
--   DROP FUNCTION IF EXISTS public.worker_report_activity(text[]);

CREATE OR REPLACE FUNCTION public.worker_report_activity(p_statuses text[])
RETURNS TABLE (worker_id uuid, pending integer, total integer, last_submitted_at timestamptz, last_reviewed_at timestamptz)
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT r.worker_id,
         (count(*) FILTER (WHERE r.status = 'pending'))::integer,
         count(*)::integer,
         max(r.created_at),
         max(r.reviewed_at)
  FROM public.worker_work_reports r
  WHERE r.status = ANY (p_statuses)
  GROUP BY r.worker_id;
$$;

REVOKE ALL ON FUNCTION public.worker_report_activity(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.worker_report_activity(text[]) TO service_role;
