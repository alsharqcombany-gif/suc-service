-- Tasks whose type is not evaluated are recorded without entering Follow-up.
-- Finishing is still subject to the same required photos and task checks.
-- Apply before deploying the app version that reads the returned final status.

BEGIN;

ALTER TABLE public.worker_work_reports
  DROP CONSTRAINT IF EXISTS worker_work_reports_status_check;
ALTER TABLE public.worker_work_reports
  ADD CONSTRAINT worker_work_reports_status_check
    CHECK (status IN ('in_progress', 'pending', 'approved', 'rejected', 'recorded', 'cancelled'));

CREATE OR REPLACE FUNCTION public.worker_work_reports_guard_update()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_before integer;
  v_after integer;
  v_min_before integer;
  v_min_after integer;
  v_evaluated boolean;
BEGIN
  IF OLD.status NOT IN ('in_progress', 'pending') THEN
    RAISE EXCEPTION 'work report % is final', OLD.id USING ERRCODE = '23514';
  END IF;
  IF (NEW.id, NEW.worker_id, NEW.vehicle_id, NEW.interrupts, NEW.task_type, NEW.started_at, NEW.participant_ids, NEW.car_wash_participants,
      NEW.voice_path, NEW.voice_content_type, NEW.voice_size_bytes,
      NEW.photo_path, NEW.photo_content_type, NEW.photo_size_bytes, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.worker_id, OLD.vehicle_id, OLD.interrupts, OLD.task_type, OLD.started_at, OLD.participant_ids, OLD.car_wash_participants,
      OLD.voice_path, OLD.voice_content_type, OLD.voice_size_bytes,
      OLD.photo_path, OLD.photo_content_type, OLD.photo_size_bytes, OLD.created_at) THEN
    RAISE EXCEPTION 'a work report''s task details cannot change' USING ERRCODE = '23514';
  END IF;

  IF NEW.title IS DISTINCT FROM OLD.title AND NOT (OLD.status = 'in_progress' AND NEW.status = 'in_progress') THEN
    RAISE EXCEPTION 'a work report''s task details cannot change' USING ERRCODE = '23514';
  END IF;

  IF OLD.status = 'in_progress' THEN
    IF public.work_report_paused(OLD.id) THEN
      RAISE EXCEPTION 'suc:on_hold' USING ERRCODE = 'P0001';
    END IF;
    IF NEW.status IN ('pending', 'recorded') THEN
      v_min_before := coalesce(OLD.min_photos_before, public.worker_task_min_photos(OLD.task_type));
      v_min_after := coalesce(OLD.min_photos_after, public.worker_task_min_photos(OLD.task_type));
      SELECT count(*) FILTER (WHERE p.phase = 'before'), count(*) FILTER (WHERE p.phase = 'after')
        INTO v_before, v_after
        FROM public.worker_work_photos p WHERE p.report_id = OLD.id;
      IF v_before < v_min_before OR v_after < v_min_after THEN
        RAISE EXCEPTION 'task % needs at least % before and % after photos', OLD.id, v_min_before, v_min_after USING ERRCODE = '23514';
      END IF;

      SELECT t.evaluated INTO v_evaluated
        FROM public.worker_task_types t WHERE t.key = OLD.task_type;
      -- A missing catalog row retains the previous reviewed workflow; only a
      -- known type explicitly configured as unevaluated may be recorded.
      v_evaluated := coalesce(v_evaluated, true);
      IF NEW.status = 'recorded' AND v_evaluated THEN
        RAISE EXCEPTION 'only unevaluated task types can be recorded directly' USING ERRCODE = '23514';
      END IF;
      IF NEW.status = 'recorded'
         AND (NEW.review_note IS NOT NULL OR NEW.reviewed_by IS NOT NULL OR NEW.reviewed_at IS NOT NULL) THEN
        RAISE EXCEPTION 'an unevaluated task cannot have review metadata' USING ERRCODE = '23514';
      END IF;
      IF NEW.status = 'pending' AND NOT v_evaluated THEN
        NEW.status := 'recorded';
      END IF;
    ELSIF NEW.status = 'in_progress' THEN
      IF (NEW.duration_minutes, NEW.completed_at, NEW.odometer_km, NEW.fuel_level, NEW.condition_check, NEW.damage_notes, NEW.min_photos_before, NEW.min_photos_after, NEW.allotted_minutes)
         IS DISTINCT FROM
         (OLD.duration_minutes, OLD.completed_at, OLD.odometer_km, OLD.fuel_level, OLD.condition_check, OLD.damage_notes, OLD.min_photos_before, OLD.min_photos_after, OLD.allotted_minutes) THEN
        RAISE EXCEPTION 'only the description and notes of a task in progress can change' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.status <> 'cancelled' THEN
      RAISE EXCEPTION 'a task in progress can only be finished or cancelled' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  -- An unevaluated task that was already waiting in Follow-up is moved out of
  -- the queue without changing its work data or assigning a reviewer/rating.
  IF NEW.status = 'recorded' THEN
    SELECT t.evaluated INTO v_evaluated
      FROM public.worker_task_types t WHERE t.key = OLD.task_type;
    IF coalesce(v_evaluated, true) THEN
      RAISE EXCEPTION 'only unevaluated task types can be recorded directly' USING ERRCODE = '23514';
    END IF;
    IF (NEW.duration_minutes, NEW.completed_at, NEW.notes, NEW.odometer_km, NEW.fuel_level, NEW.condition_check, NEW.damage_notes,
        NEW.review_note, NEW.reviewed_by, NEW.reviewed_at, NEW.rating, NEW.type_stars, NEW.followup_rating, NEW.followup_stars)
       IS DISTINCT FROM
       (OLD.duration_minutes, OLD.completed_at, OLD.notes, OLD.odometer_km, OLD.fuel_level, OLD.condition_check, OLD.damage_notes,
        OLD.review_note, OLD.reviewed_by, OLD.reviewed_at, OLD.rating, OLD.type_stars, OLD.followup_rating, OLD.followup_stars) THEN
      RAISE EXCEPTION 'recording an unevaluated task cannot change its work data' USING ERRCODE = '23514';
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

-- Clear existing unevaluated tasks from Follow-up as part of the same change.
UPDATE public.worker_work_reports r
   SET status = 'recorded'
 WHERE r.status = 'pending'
   AND EXISTS (SELECT 1 FROM public.worker_task_types t WHERE t.key = r.task_type AND NOT t.evaluated);

COMMIT;

-- Rollback:
--   restore worker_work_reports_guard_update() from 20261220190000_priority_tasks.sql;
--   ALTER TABLE public.worker_work_reports DROP CONSTRAINT worker_work_reports_status_check;
--   ALTER TABLE public.worker_work_reports ADD CONSTRAINT worker_work_reports_status_check
--     CHECK (status IN ('in_progress', 'pending', 'approved', 'rejected', 'cancelled'));
