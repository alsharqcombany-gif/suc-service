-- Branch evaluation: task points and the 10-star scale.
--
-- Decided by the user on 2026-12-19:
--   * Ratings go from 1 to 10 instead of 1 to 5. Follow-up's task rating
--     (worker_work_reports.followup_rating) now accepts 1–10, and the 1–5
--     ratings already given are cleared (user decision: clear, not convert).
--   * "Tasks in the period" becomes a points system: the Admin sets
--     "N tasks = P points", the points that make one star, and a harder tier
--     (from S stars on, the same P points need M tasks). Points accumulate
--     over the period; stars = points ÷ points per star, at most 10. The
--     shape is validated by the app (features/excellence/evaluation.ts).
--
-- Contents:
--   1. Existing Follow-up ratings cleared, only while the 1–5 constraint is
--      still in place. The rating triggers freeze the value after approval
--      and the guard trigger refuses changes to final reports, so the
--      table's user triggers are switched off for this one UPDATE only
--      (inside this transaction).
--   2. followup_rating CHECK: 1–10 (approved tasks only, as before).
--   3. Stored evaluations: a volume criterion in the daily-target shape
--      (minimum / target / full) becomes the points shape: N = its minimum,
--      P = 10, 10 points a star, harder from 7 stars with M = its full mark
--      (the user's example: 7 tasks = 10 points, 10 points = 1 star). It
--      keeps its on/off state and weight; the Admin can adjust the values.
--
-- Access model unchanged: server-only (service_role); the app authorizes
-- `work:review` and `evaluations:manage`.
--
-- Requires 20261220100000. Apply BEFORE deploying the app version that uses
-- it: the version before sends at most 5 and reads the old volume shape (it
-- would hide converted evaluations until the new version is deployed).
-- Safe to re-run. Rollback: end of file (cleared ratings cannot be restored).

BEGIN;

-- ── 1–2. Follow-up's rating: clear the 1–5 ratings, then allow 1–10 ────────
-- Only while the 1–5 constraint is still in place, so a re-run never clears
-- ratings given on the new scale.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.worker_work_reports'::regclass AND conname = 'worker_work_reports_followup_rating'
      AND pg_get_constraintdef(oid) LIKE '%5%' AND pg_get_constraintdef(oid) NOT LIKE '%10%'
  ) THEN
    ALTER TABLE public.worker_work_reports DISABLE TRIGGER USER;
    UPDATE public.worker_work_reports SET followup_rating = NULL WHERE followup_rating IS NOT NULL;
    ALTER TABLE public.worker_work_reports ENABLE TRIGGER USER;
  END IF;
END $$;
ALTER TABLE public.worker_work_reports DROP CONSTRAINT IF EXISTS worker_work_reports_followup_rating;
ALTER TABLE public.worker_work_reports
  ADD CONSTRAINT worker_work_reports_followup_rating CHECK (followup_rating IS NULL OR (followup_rating BETWEEN 1 AND 10 AND status = 'approved'));

-- ── 3. Stored evaluations: volume → points ──────────────────────────────────
UPDATE public.branch_evaluations
  SET criteria = jsonb_set(criteria, '{volume}', jsonb_build_object(
    'enabled', coalesce((criteria -> 'volume' ->> 'enabled')::boolean, false),
    'weight', coalesce(criteria -> 'volume' -> 'weight', '1'::jsonb),
    'tasks', coalesce(criteria -> 'volume' -> 'minimum', '7'::jsonb),
    'points', 10,
    'pointsPerStar', 10,
    'hardFrom', 7,
    'hardTasks', coalesce(criteria -> 'volume' -> 'full', '15'::jsonb)))
  WHERE criteria -> 'volume' ? 'minimum' AND NOT (criteria -> 'volume' ? 'tasks');

COMMIT;

-- Rollback (ratings above 5 must be cleared first; evaluations keep the
-- points shape, which the older app refuses for an enabled volume criterion):
--   BEGIN;
--   ALTER TABLE public.worker_work_reports DISABLE TRIGGER USER;
--   UPDATE public.worker_work_reports SET followup_rating = NULL WHERE followup_rating > 5;
--   ALTER TABLE public.worker_work_reports ENABLE TRIGGER USER;
--   ALTER TABLE public.worker_work_reports DROP CONSTRAINT IF EXISTS worker_work_reports_followup_rating;
--   ALTER TABLE public.worker_work_reports ADD CONSTRAINT worker_work_reports_followup_rating
--     CHECK (followup_rating IS NULL OR (followup_rating BETWEEN 1 AND 5 AND status = 'approved'));
--   COMMIT;
