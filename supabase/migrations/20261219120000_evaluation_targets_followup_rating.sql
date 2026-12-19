-- Branch evaluation: daily task targets and Follow-up's own task rating.
--
-- Requested by the user on 2026-12-19:
--   * Custom rules are removed from evaluations.
--   * "Task ratings": the Admin chooses, per evaluation, who rates: the Admin
--     (the 1–5 rating set on the task type, copied at approval, unchanged) or
--     Follow-up, who gives each task its own 1–5 rating when approving it.
--   * "Tasks in the period" becomes a daily target (minimum / target / full
--     mark): each worked day earns 0–5 stars, averaged over the period. The
--     app needs the tasks grouped per Asia/Riyadh day.
--
-- Contents:
--   1. worker_work_reports.followup_rating (1–5, approved tasks only), set by
--      the reviewer with the approval and never changed after.
--   2. Rating triggers (from 20261217150000) keep it: supplied only on
--      pending → approved, cleared on insert, frozen otherwise.
--   3. evaluation_task_buckets() also groups by Riyadh day and returns the
--      Follow-up rating (return type changes: DROP + CREATE).
--   4. Stored evaluations: the "rules" criterion is dropped; a volume
--      criterion in the old shape (every / stars) is switched off (none
--      existed in suc-services when written).
--
-- Access model unchanged: server-only (service_role); the app authorizes
-- `work:review` and `evaluations:manage`.
--
-- Requires 20261217150000. Apply BEFORE deploying the app version that uses
-- it; the version before ignores the new column and bucket fields. Safe to
-- re-run. Rollback: end of file.

BEGIN;

-- ── 1. Follow-up's rating ───────────────────────────────────────────────────
ALTER TABLE public.worker_work_reports ADD COLUMN IF NOT EXISTS followup_rating smallint;
ALTER TABLE public.worker_work_reports DROP CONSTRAINT IF EXISTS worker_work_reports_followup_rating;
ALTER TABLE public.worker_work_reports
  ADD CONSTRAINT worker_work_reports_followup_rating CHECK (followup_rating IS NULL OR (followup_rating BETWEEN 1 AND 5 AND status = 'approved'));

-- ── 2. Triggers ─────────────────────────────────────────────────────────────
-- Same as 20261217150000 plus followup_rating: the reviewer's value is kept
-- only on the approval itself.
CREATE OR REPLACE FUNCTION public.worker_work_reports_rating_snapshot()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.status = 'pending' AND NEW.status = 'approved' THEN
    SELECT t.rating, t.evaluation_stars INTO NEW.rating, NEW.type_stars
      FROM public.worker_task_types t WHERE t.key = OLD.task_type;
    IF NOT FOUND THEN
      NEW.rating := NULL;
      NEW.type_stars := NULL;
    END IF;
    NEW.difficulty_stars := (SELECT d.stars FROM public.evaluation_difficulty_stars d WHERE d.difficulty = OLD.difficulty);
  ELSE
    NEW.rating := OLD.rating;
    NEW.type_stars := OLD.type_stars;
    NEW.difficulty_stars := OLD.difficulty_stars;
    NEW.followup_rating := OLD.followup_rating;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_rating_snapshot() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.worker_work_reports_rating_insert()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.rating := NULL;
  NEW.type_stars := NULL;
  NEW.difficulty_stars := NULL;
  NEW.followup_rating := NULL;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_rating_insert() FROM PUBLIC, anon, authenticated;

-- ── 3. Finished tasks of a period, grouped per day ──────────────────────────
-- As in 20261217150000, plus day (Asia/Riyadh date of completed_at) and
-- followup_rating in the grouping.
DROP FUNCTION IF EXISTS public.evaluation_task_buckets(timestamptz, timestamptz);
CREATE FUNCTION public.evaluation_task_buckets(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (worker_id uuid, day date, task_type text, status text, rating smallint, followup_rating smallint, on_time boolean, tasks integer, stars numeric, starred integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.worker_id, (r.completed_at AT TIME ZONE 'Asia/Riyadh')::date AS day, r.task_type, r.status, r.rating, r.followup_rating,
         CASE WHEN r.allotted_minutes IS NULL OR r.duration_minutes IS NULL THEN NULL ELSE r.duration_minutes <= r.allotted_minutes END AS on_time,
         count(*)::integer AS tasks,
         coalesce(sum(coalesce(r.type_stars, 0) + coalesce(r.difficulty_stars, 0)) FILTER (WHERE r.type_stars IS NOT NULL OR r.difficulty_stars IS NOT NULL), 0) AS stars,
         (count(*) FILTER (WHERE r.type_stars IS NOT NULL OR r.difficulty_stars IS NOT NULL))::integer AS starred
  FROM public.worker_work_reports r
  WHERE r.status IN ('pending', 'approved', 'rejected')
    AND r.completed_at >= p_from AND r.completed_at < p_to
  GROUP BY 1, 2, 3, 4, 5, 6, 7
  ORDER BY 1, 2, 3, 4, 5, 6, 7;
$$;
REVOKE ALL ON FUNCTION public.evaluation_task_buckets(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.evaluation_task_buckets(timestamptz, timestamptz) TO service_role;

-- ── 4. Stored evaluations ───────────────────────────────────────────────────
UPDATE public.branch_evaluations
  SET criteria = criteria - 'rules'
  WHERE criteria ? 'rules';
UPDATE public.branch_evaluations
  SET criteria = jsonb_set(criteria, '{volume}', '{"enabled": false, "weight": 1}'::jsonb)
  WHERE criteria -> 'volume' ? 'every';

COMMIT;

-- Rollback (stored evaluations keep their new shape; the older app reads a
-- missing rules criterion as off):
--   BEGIN;
--   DROP FUNCTION IF EXISTS public.evaluation_task_buckets(timestamptz, timestamptz);
--   restore evaluation_task_buckets(), worker_work_reports_rating_snapshot() and
--     worker_work_reports_rating_insert() from 20261217150000;
--   ALTER TABLE public.worker_work_reports DROP CONSTRAINT IF EXISTS worker_work_reports_followup_rating,
--     DROP COLUMN IF EXISTS followup_rating;
--   COMMIT;
