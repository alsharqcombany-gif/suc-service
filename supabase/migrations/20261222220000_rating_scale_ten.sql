-- Ratings out of 10 across the system (user decision 2026-12-22).
--
-- Decided by the user on 2026-12-22:
--   * Every rating still on the 1–5 scale moves to 1–10: the task-type rating
--     (worker_task_types.rating, copied onto a task when Follow-up approves it,
--     worker_work_reports.rating) and the four workshop criteria
--     (workshop_ratings.quality / speed / cost / service).
--   * Ratings already given are doubled (4 of 5 becomes 8 of 10), so past
--     results keep their meaning.
--   * Follow-up's own rating and the branch-evaluation stars were already
--     out of 10 (20261220110000) and are untouched.
--
-- Contents, per table: whether it is still on 1–5 is read from its constraint
-- first (a re-run never doubles twice); the constraint is dropped, the values
-- doubled, and the constraint added back as 1–10. worker_work_reports and worker_task_types have
-- triggers that freeze a rating after approval, refuse changes to final
-- reports or types, and signal live pages for each row, so their user triggers
-- are switched off for the one UPDATE only (inside this transaction), as in
-- 20261220110000. worker_task_ratings is unused since 20261209140000 and is
-- converted only so its rollback path keeps the same scale.
--
-- Access model unchanged. Apply BEFORE deploying the app version that reads
-- 1–10: the version before refuses workshop ratings above 5 and shows "of 5".
-- Safe to re-run. Rollback: end of file.

BEGIN;

DO $$
DECLARE
  -- Whether each table is still on 1–5, read before its constraint is replaced.
  v_types    boolean := EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.worker_task_types'::regclass AND conname = 'worker_task_types_rating_check' AND pg_get_constraintdef(oid) LIKE '%<= 5)%');
  v_reports  boolean := EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.worker_work_reports'::regclass AND conname = 'worker_work_reports_rating' AND pg_get_constraintdef(oid) LIKE '%<= 5)%');
  v_legacy   boolean := EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.worker_task_ratings'::regclass AND conname = 'worker_task_ratings_rating_check' AND pg_get_constraintdef(oid) LIKE '%<= 5)%');
  v_workshop boolean := EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'public.workshop_ratings'::regclass AND conname = 'workshop_ratings_quality_check' AND pg_get_constraintdef(oid) LIKE '%<= 5)%');
BEGIN
  ALTER TABLE public.worker_task_types DROP CONSTRAINT IF EXISTS worker_task_types_rating_check;
  ALTER TABLE public.worker_work_reports DROP CONSTRAINT IF EXISTS worker_work_reports_rating;
  ALTER TABLE public.worker_task_ratings DROP CONSTRAINT IF EXISTS worker_task_ratings_rating_check;
  ALTER TABLE public.workshop_ratings
    DROP CONSTRAINT IF EXISTS workshop_ratings_quality_check, DROP CONSTRAINT IF EXISTS workshop_ratings_speed_check,
    DROP CONSTRAINT IF EXISTS workshop_ratings_cost_check, DROP CONSTRAINT IF EXISTS workshop_ratings_service_check;

  IF v_types THEN
    ALTER TABLE public.worker_task_types DISABLE TRIGGER USER;
    UPDATE public.worker_task_types SET rating = rating * 2 WHERE rating IS NOT NULL;
    ALTER TABLE public.worker_task_types ENABLE TRIGGER USER;
  END IF;
  IF v_reports THEN
    ALTER TABLE public.worker_work_reports DISABLE TRIGGER USER;
    UPDATE public.worker_work_reports SET rating = rating * 2 WHERE rating IS NOT NULL;
    ALTER TABLE public.worker_work_reports ENABLE TRIGGER USER;
  END IF;
  IF v_legacy THEN
    UPDATE public.worker_task_ratings SET rating = rating * 2;
  END IF;
  IF v_workshop THEN
    UPDATE public.workshop_ratings SET quality = quality * 2, speed = speed * 2, cost = cost * 2, service = service * 2;
  END IF;
END $$;

ALTER TABLE public.worker_task_types ADD CONSTRAINT worker_task_types_rating_check CHECK (rating IS NULL OR rating BETWEEN 1 AND 10);
ALTER TABLE public.worker_work_reports ADD CONSTRAINT worker_work_reports_rating CHECK (rating IS NULL OR (rating BETWEEN 1 AND 10 AND status = 'approved'));
ALTER TABLE public.worker_task_ratings ADD CONSTRAINT worker_task_ratings_rating_check CHECK (rating BETWEEN 1 AND 10);
ALTER TABLE public.workshop_ratings
  ADD CONSTRAINT workshop_ratings_quality_check CHECK (quality BETWEEN 1 AND 10),
  ADD CONSTRAINT workshop_ratings_speed_check   CHECK (speed   BETWEEN 1 AND 10),
  ADD CONSTRAINT workshop_ratings_cost_check    CHECK (cost    BETWEEN 1 AND 10),
  ADD CONSTRAINT workshop_ratings_service_check CHECK (service BETWEEN 1 AND 10);

COMMIT;

-- Rollback (halves every rating, rounding up; a rating given on the new scale
-- loses its odd point):
--   BEGIN;
--   ALTER TABLE public.worker_task_types DROP CONSTRAINT IF EXISTS worker_task_types_rating_check;
--   ALTER TABLE public.worker_work_reports DROP CONSTRAINT IF EXISTS worker_work_reports_rating;
--   ALTER TABLE public.worker_task_ratings DROP CONSTRAINT IF EXISTS worker_task_ratings_rating_check;
--   ALTER TABLE public.workshop_ratings DROP CONSTRAINT IF EXISTS workshop_ratings_quality_check, DROP CONSTRAINT IF EXISTS workshop_ratings_speed_check,
--     DROP CONSTRAINT IF EXISTS workshop_ratings_cost_check, DROP CONSTRAINT IF EXISTS workshop_ratings_service_check;
--   ALTER TABLE public.worker_task_types DISABLE TRIGGER USER;
--   UPDATE public.worker_task_types SET rating = (rating + 1) / 2 WHERE rating IS NOT NULL;
--   ALTER TABLE public.worker_task_types ENABLE TRIGGER USER;
--   ALTER TABLE public.worker_work_reports DISABLE TRIGGER USER;
--   UPDATE public.worker_work_reports SET rating = (rating + 1) / 2 WHERE rating IS NOT NULL;
--   ALTER TABLE public.worker_work_reports ENABLE TRIGGER USER;
--   UPDATE public.worker_task_ratings SET rating = (rating + 1) / 2;
--   UPDATE public.workshop_ratings SET quality = (quality + 1) / 2, speed = (speed + 1) / 2, cost = (cost + 1) / 2, service = (service + 1) / 2;
--   ALTER TABLE public.worker_task_types ADD CONSTRAINT worker_task_types_rating_check CHECK (rating IS NULL OR rating BETWEEN 1 AND 5);
--   ALTER TABLE public.worker_work_reports ADD CONSTRAINT worker_work_reports_rating CHECK (rating IS NULL OR (rating BETWEEN 1 AND 5 AND status = 'approved'));
--   ALTER TABLE public.worker_task_ratings ADD CONSTRAINT worker_task_ratings_rating_check CHECK (rating BETWEEN 1 AND 5);
--   ALTER TABLE public.workshop_ratings
--     ADD CONSTRAINT workshop_ratings_quality_check CHECK (quality BETWEEN 1 AND 5), ADD CONSTRAINT workshop_ratings_speed_check CHECK (speed BETWEEN 1 AND 5),
--     ADD CONSTRAINT workshop_ratings_cost_check CHECK (cost BETWEEN 1 AND 5), ADD CONSTRAINT workshop_ratings_service_check CHECK (service BETWEEN 1 AND 5);
--   COMMIT;
