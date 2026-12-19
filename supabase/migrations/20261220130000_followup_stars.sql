-- Follow-up stars (1–10 per approved task): the evaluations' 4th criterion.
--
-- Decided by the user on 2026-12-19: besides the 0–10 points (which join
-- the task points), Follow-up can give each approved task 1–10 stars; the
-- "Follow-up stars" criterion is their average out of 10 (no minimum, live
-- during the period). What Follow-up must enter for a task (points, stars,
-- both or neither) follows the active evaluations covering its Workers, by
-- name or by branch; the app requires and checks it on the server
-- (`features/work/actions.ts`).
--
-- Contents:
--   1. worker_work_reports.followup_stars (1–10, approved tasks only).
--   2. Rating triggers (from 20261219180000): kept only when set with the
--      approval itself, cleared on insert, frozen otherwise.
--   3. evaluation_task_buckets() also groups by and returns followup_stars
--      (return type changes: DROP + CREATE; otherwise as 20261220100000).
--
-- Access model unchanged: server-only (service_role); the app authorizes
-- `work:review` and `evaluations:manage`.
--
-- Requires 20261220120000. Apply BEFORE deploying the app version that uses
-- it (it reads the new column and bucket field); the version before ignores
-- them. Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Follow-up's stars ────────────────────────────────────────────────────
ALTER TABLE public.worker_work_reports ADD COLUMN IF NOT EXISTS followup_stars smallint;
ALTER TABLE public.worker_work_reports DROP CONSTRAINT IF EXISTS worker_work_reports_followup_stars;
ALTER TABLE public.worker_work_reports
  ADD CONSTRAINT worker_work_reports_followup_stars CHECK (followup_stars IS NULL OR (followup_stars BETWEEN 1 AND 10 AND status = 'approved'));

-- ── 2. Triggers ─────────────────────────────────────────────────────────────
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
  ELSE
    NEW.rating := OLD.rating;
    NEW.type_stars := OLD.type_stars;
    NEW.followup_rating := OLD.followup_rating;
    NEW.followup_stars := OLD.followup_stars;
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
  NEW.followup_rating := NULL;
  NEW.followup_stars := NULL;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_rating_insert() FROM PUBLIC, anon, authenticated;

-- ── 3. Evaluation buckets ───────────────────────────────────────────────────
DROP FUNCTION IF EXISTS public.evaluation_task_buckets(timestamptz, timestamptz);
CREATE FUNCTION public.evaluation_task_buckets(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (worker_id uuid, day date, task_type text, status text, rating smallint, followup_rating smallint, followup_stars smallint, on_time boolean, tasks integer, stars numeric, starred integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT w.credited AS worker_id, (r.completed_at AT TIME ZONE 'Asia/Riyadh')::date AS day, r.task_type, r.status, r.rating, r.followup_rating, r.followup_stars,
         CASE WHEN r.allotted_minutes IS NULL OR r.duration_minutes IS NULL THEN NULL ELSE r.duration_minutes <= r.allotted_minutes END AS on_time,
         count(*)::integer AS tasks,
         coalesce(sum(r.type_stars), 0) AS stars,
         (count(r.type_stars))::integer AS starred
  FROM public.worker_work_reports r
  CROSS JOIN LATERAL unnest(ARRAY[r.worker_id] || CASE WHEN r.credit_participants THEN r.participant_ids ELSE '{}'::uuid[] END) AS w(credited)
  WHERE r.status IN ('pending', 'approved', 'rejected')
    AND r.completed_at >= p_from AND r.completed_at < p_to
    AND NOT EXISTS (SELECT 1 FROM public.worker_task_types t WHERE t.key = r.task_type AND NOT t.evaluated)
  GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
  ORDER BY 1, 2, 3, 4, 5, 6, 7, 8;
$$;
REVOKE ALL ON FUNCTION public.evaluation_task_buckets(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.evaluation_task_buckets(timestamptz, timestamptz) TO service_role;

COMMIT;

-- Rollback (the stars given are lost):
--   BEGIN;
--   restore evaluation_task_buckets() from 20261220100000 (DROP + CREATE) and
--   the two rating trigger functions from 20261219180000;
--   ALTER TABLE public.worker_work_reports DROP COLUMN IF EXISTS followup_stars;
--   COMMIT;
