-- The photo of the vehicle's plate, with which a task starts (user request 2027-01-02).
--
-- The first photo of a task is the plate's. It is one more than the number the type asks for, so it is kept apart
-- from the "before" and "after" photos and never counts as one of them.
--
-- Contents:
--   1. worker_work_photos.phase also takes 'plate'.
--   2. worker_work_photos_guard_insert(): one plate photo a task; "before" and "after" as in 20261230235000.
--
-- The finish does not ask for it: tasks started before this, or recorded on a device by the earlier version, have none.
-- EFFECT ON EXISTING DATA: none. The app version before this one never writes 'plate', but cannot show a task that has
-- one: do not return to it once there are such photos.
-- Safe to re-run. Rollback: end of file.

BEGIN;

ALTER TABLE public.worker_work_photos DROP CONSTRAINT IF EXISTS worker_work_photos_phase_check;
ALTER TABLE public.worker_work_photos ADD CONSTRAINT worker_work_photos_phase_check CHECK (phase IN ('before', 'after', 'plate'));

CREATE OR REPLACE FUNCTION public.worker_work_photos_guard_insert()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_status text;
  v_required integer;
  v_limit integer;
BEGIN
  -- Locks the task row so a concurrent finish, or another photo, sees a stable count.
  SELECT r.status, CASE NEW.phase WHEN 'plate' THEN 1 ELSE
           coalesce(CASE NEW.phase WHEN 'before' THEN r.min_photos_before ELSE r.min_photos_after END, public.worker_task_min_photos(r.task_type)) END
    INTO v_status, v_required
    FROM public.worker_work_reports r WHERE r.id = NEW.report_id FOR UPDATE;
  IF v_status IS DISTINCT FROM 'in_progress' THEN
    RAISE EXCEPTION 'photos can be added only to a task in progress' USING ERRCODE = '23514';
  END IF;
  v_limit := CASE WHEN v_required > 0 THEN v_required ELSE 20 END;
  IF (SELECT count(*) FROM public.worker_work_photos p WHERE p.report_id = NEW.report_id AND p.phase = NEW.phase) >= v_limit THEN
    RAISE EXCEPTION 'this task takes % % photos', v_limit, NEW.phase USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_photos_guard_insert() FROM PUBLIC, anon, authenticated;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20270102090000', 'task_plate_photo') ON CONFLICT DO NOTHING;

COMMIT;

-- Rollback (only while no photo has phase 'plate'):
--   BEGIN;
--   Run CREATE OR REPLACE FUNCTION public.worker_work_photos_guard_insert from 20261230235000_task_photos_exact.sql.
--   ALTER TABLE public.worker_work_photos DROP CONSTRAINT worker_work_photos_phase_check;
--   ALTER TABLE public.worker_work_photos ADD CONSTRAINT worker_work_photos_phase_check CHECK (phase IN ('before', 'after'));
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20270102090000';
--   COMMIT;
