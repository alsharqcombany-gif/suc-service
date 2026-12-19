-- Task types: «بتقييم» / «بدون تقييم» (counted in evaluations or not).
--
-- Requested by the user on 2026-12-19: in the task-type dialog the 1–5
-- rating choice becomes two choices, with evaluation or without. A type
-- "with evaluation" has its tasks counted by the Admin's evaluations (how
-- they are scored is set in the evaluation itself); a type "without
-- evaluation" is left out of every evaluation.
--
-- Contents:
--   1. worker_task_types.evaluated (boolean, default true). Every existing
--      type starts «بتقييم» (user decision 2026-12-19); the Admin switches
--      off the ones to leave out.
--   2. An added type no longer needs a rating (the dialog no longer sets
--      one); the stored ratings stay and are still copied at approval.
--   3. evaluation_task_buckets(): as in 20261219180000, leaving out tasks
--      whose type is currently "without evaluation" (current setting, also
--      for past periods, as every other evaluation setting).
--
-- Access model unchanged: server-only (service_role); the app authorizes
-- `evaluations:manage`.
--
-- Requires 20261219180000. Apply BEFORE deploying the app version that uses
-- it; the version before ignores the column (and still sends a rating for
-- new types). Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. With / without evaluation ────────────────────────────────────────────
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'worker_task_types' AND column_name = 'evaluated') THEN
    ALTER TABLE public.worker_task_types ADD COLUMN evaluated boolean NOT NULL DEFAULT true;
  END IF;
END $$;

-- ── 2. Added types: names required, rating optional ─────────────────────────
ALTER TABLE public.worker_task_types DROP CONSTRAINT IF EXISTS worker_task_types_custom;
ALTER TABLE public.worker_task_types
  ADD CONSTRAINT worker_task_types_custom CHECK (
    CASE WHEN builtin THEN names IS NULL
         ELSE names IS NOT NULL AND public.worker_task_type_names_valid(names) END
  );

-- ── 3. Finished tasks of a period, evaluated types only ─────────────────────
CREATE OR REPLACE FUNCTION public.evaluation_task_buckets(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (worker_id uuid, day date, task_type text, status text, rating smallint, followup_rating smallint, on_time boolean, tasks integer, stars numeric, starred integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT w.credited AS worker_id, (r.completed_at AT TIME ZONE 'Asia/Riyadh')::date AS day, r.task_type, r.status, r.rating, r.followup_rating,
         CASE WHEN r.allotted_minutes IS NULL OR r.duration_minutes IS NULL THEN NULL ELSE r.duration_minutes <= r.allotted_minutes END AS on_time,
         count(*)::integer AS tasks,
         coalesce(sum(r.type_stars), 0) AS stars,
         (count(r.type_stars))::integer AS starred
  FROM public.worker_work_reports r
  CROSS JOIN LATERAL unnest(ARRAY[r.worker_id] || CASE WHEN r.credit_participants THEN r.participant_ids ELSE '{}'::uuid[] END) AS w(credited)
  WHERE r.status IN ('pending', 'approved', 'rejected')
    AND r.completed_at >= p_from AND r.completed_at < p_to
    AND NOT EXISTS (SELECT 1 FROM public.worker_task_types t WHERE t.key = r.task_type AND NOT t.evaluated)
  GROUP BY 1, 2, 3, 4, 5, 6, 7
  ORDER BY 1, 2, 3, 4, 5, 6, 7;
$$;
REVOKE ALL ON FUNCTION public.evaluation_task_buckets(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.evaluation_task_buckets(timestamptz, timestamptz) TO service_role;

COMMIT;

-- Rollback (added types created without a rating must get one first):
--   BEGIN;
--   restore evaluation_task_buckets() from 20261219180000;
--   ALTER TABLE public.worker_task_types DROP CONSTRAINT IF EXISTS worker_task_types_custom;
--   ALTER TABLE public.worker_task_types ADD CONSTRAINT worker_task_types_custom CHECK (
--     CASE WHEN builtin THEN names IS NULL
--          ELSE names IS NOT NULL AND public.worker_task_type_names_valid(names) AND rating IS NOT NULL END);
--   ALTER TABLE public.worker_task_types DROP COLUMN IF EXISTS evaluated;
--   COMMIT;
