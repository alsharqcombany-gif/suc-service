-- Photo minimums per task type, "before" and "after" separately.
--
-- Requested by the user on 2026-12-09: the Admin sets, for a type they add,
-- the minimum number of "before" photos and of "after" photos (0 = optional,
-- so a type may need only before photos, only after photos, or none), and can
-- change them later. Built-in types keep their fixed minimums (same number on
-- both sides, as in worker_task_min_photos), shown but not editable.
--
-- Contents:
--   1. worker_task_types.min_photos_before / min_photos_after (0–20), filled
--      for built-in types from worker_task_min_photos; built-in values are
--      locked by the guard trigger.
--   2. worker_work_reports.min_photos_before / min_photos_after: copied from
--      the type when the task starts (like task_type_names), never changed
--      afterwards, so editing a type never changes what a running or past task
--      needed. NULL only on reports recorded before this migration.
--   3. The finish check (worker_work_reports_guard_update) uses the task's own
--      minimums per side, falling back to worker_task_min_photos for older
--      reports.
--
-- Requires 20261209160000. Apply BEFORE deploying the app version that reads
-- these columns. Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Minimums per type ────────────────────────────────────────────────────
ALTER TABLE public.worker_task_types
  ADD COLUMN IF NOT EXISTS min_photos_before smallint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS min_photos_after  smallint NOT NULL DEFAULT 0;
ALTER TABLE public.worker_task_types DROP CONSTRAINT IF EXISTS worker_task_types_min_photos;
ALTER TABLE public.worker_task_types
  ADD CONSTRAINT worker_task_types_min_photos CHECK (min_photos_before BETWEEN 0 AND 20 AND min_photos_after BETWEEN 0 AND 20);

-- Built-in minimums, before the guard below locks them.
ALTER TABLE public.worker_task_types DISABLE TRIGGER worker_task_types_guard;
UPDATE public.worker_task_types
SET min_photos_before = public.worker_task_min_photos(key), min_photos_after = public.worker_task_min_photos(key)
WHERE builtin;
ALTER TABLE public.worker_task_types ENABLE TRIGGER worker_task_types_guard;

-- The key, kind, and creation record never change; built-in types keep their
-- minimums and are never deleted.
CREATE OR REPLACE FUNCTION public.worker_task_types_guard()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.builtin THEN
      RAISE EXCEPTION 'built-in task types cannot be deleted' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF (NEW.key, NEW.builtin, NEW.created_by, NEW.created_at) IS DISTINCT FROM (OLD.key, OLD.builtin, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'task type identity is immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.builtin AND (NEW.min_photos_before, NEW.min_photos_after) IS DISTINCT FROM (OLD.min_photos_before, OLD.min_photos_after) THEN
    RAISE EXCEPTION 'built-in photo minimums are fixed' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_task_types_guard() FROM PUBLIC, anon, authenticated;

-- ── 2. Minimums copied onto each task at start ──────────────────────────────
ALTER TABLE public.worker_work_reports
  ADD COLUMN IF NOT EXISTS min_photos_before smallint,
  ADD COLUMN IF NOT EXISTS min_photos_after  smallint;

CREATE OR REPLACE FUNCTION public.worker_work_reports_type_names_snapshot()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT t.names, t.min_photos_before, t.min_photos_after
      INTO NEW.task_type_names, NEW.min_photos_before, NEW.min_photos_after
      FROM public.worker_task_types t WHERE t.key = NEW.task_type;
    IF NOT FOUND THEN
      NEW.task_type_names := NULL;
      NEW.min_photos_before := NULL;
      NEW.min_photos_after := NULL;
    END IF;
  ELSE
    NEW.task_type_names := OLD.task_type_names;
    NEW.min_photos_before := OLD.min_photos_before;
    NEW.min_photos_after := OLD.min_photos_after;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_type_names_snapshot() FROM PUBLIC, anon, authenticated;

-- Existing typed tasks get their type's current minimums (one-time copy; finished tasks are otherwise locked).
ALTER TABLE public.worker_work_reports DISABLE TRIGGER worker_work_reports_guard_update;
ALTER TABLE public.worker_work_reports DISABLE TRIGGER worker_work_reports_type_names_snapshot;
ALTER TABLE public.worker_work_reports DISABLE TRIGGER worker_work_reports_signal_branch;
UPDATE public.worker_work_reports r
SET min_photos_before = t.min_photos_before, min_photos_after = t.min_photos_after
FROM public.worker_task_types t
WHERE t.key = r.task_type AND r.min_photos_before IS NULL;
ALTER TABLE public.worker_work_reports ENABLE TRIGGER worker_work_reports_signal_branch;
ALTER TABLE public.worker_work_reports ENABLE TRIGGER worker_work_reports_type_names_snapshot;
ALTER TABLE public.worker_work_reports ENABLE TRIGGER worker_work_reports_guard_update;

-- ── 3. Finish check per side ────────────────────────────────────────────────
-- Same as 20261209100000 except the minimums: the task's own, per side.
CREATE OR REPLACE FUNCTION public.worker_work_reports_guard_update()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_before integer;
  v_after integer;
  v_min_before integer;
  v_min_after integer;
BEGIN
  IF OLD.status NOT IN ('in_progress', 'pending') THEN
    RAISE EXCEPTION 'work report % is final', OLD.id USING ERRCODE = '23514';
  END IF;
  IF (NEW.id, NEW.worker_id, NEW.vehicle_id, NEW.title, NEW.task_type, NEW.difficulty, NEW.started_at, NEW.participant_ids, NEW.car_wash_participants,
      NEW.voice_path, NEW.voice_content_type, NEW.voice_size_bytes,
      NEW.photo_path, NEW.photo_content_type, NEW.photo_size_bytes, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.worker_id, OLD.vehicle_id, OLD.title, OLD.task_type, OLD.difficulty, OLD.started_at, OLD.participant_ids, OLD.car_wash_participants,
      OLD.voice_path, OLD.voice_content_type, OLD.voice_size_bytes,
      OLD.photo_path, OLD.photo_content_type, OLD.photo_size_bytes, OLD.created_at) THEN
    RAISE EXCEPTION 'a work report''s task details cannot change' USING ERRCODE = '23514';
  END IF;

  IF OLD.status = 'in_progress' THEN
    IF NEW.status = 'pending' THEN
      v_min_before := coalesce(OLD.min_photos_before, public.worker_task_min_photos(OLD.task_type));
      v_min_after := coalesce(OLD.min_photos_after, public.worker_task_min_photos(OLD.task_type));
      SELECT count(*) FILTER (WHERE p.phase = 'before'), count(*) FILTER (WHERE p.phase = 'after')
        INTO v_before, v_after
        FROM public.worker_work_photos p WHERE p.report_id = OLD.id;
      IF v_before < v_min_before OR v_after < v_min_after THEN
        RAISE EXCEPTION 'task % needs at least % before and % after photos', OLD.id, v_min_before, v_min_after USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.status <> 'cancelled' THEN
      RAISE EXCEPTION 'a task in progress can only be finished or cancelled' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- OLD.status = 'pending': only the review decision.
  IF NEW.status NOT IN ('approved', 'rejected')
     OR (NEW.duration_minutes, NEW.completed_at, NEW.notes, NEW.odometer_km, NEW.fuel_level, NEW.condition_check, NEW.damage_notes)
        IS DISTINCT FROM
        (OLD.duration_minutes, OLD.completed_at, OLD.notes, OLD.odometer_km, OLD.fuel_level, OLD.condition_check, OLD.damage_notes) THEN
    RAISE EXCEPTION 'only a review decision may change a finished work report' USING ERRCODE = '23514';
  END IF;
  IF NEW.reviewed_by = OLD.worker_id THEN
    RAISE EXCEPTION 'a worker cannot review their own work' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_guard_update() FROM PUBLIC, anon, authenticated;

COMMIT;

-- Rollback:
--   BEGIN;
--   restore worker_work_reports_guard_update() from 20261209100000,
--     worker_work_reports_type_names_snapshot() from 20261209160000,
--     worker_task_types_guard() from 20261209140000;
--   ALTER TABLE public.worker_work_reports DROP COLUMN min_photos_before, DROP COLUMN min_photos_after;
--   ALTER TABLE public.worker_task_types DROP CONSTRAINT worker_task_types_min_photos,
--     DROP COLUMN min_photos_before, DROP COLUMN min_photos_after;
--   COMMIT;
