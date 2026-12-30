-- A task takes exactly the photos its type asks for, no more and no fewer (user decision 2026-12-30).
--
-- Until now the number was a minimum: a side with 5 required photos took up to 20.
--
-- Contents:
--   1. worker_work_photos_guard_insert(): a side takes at most the number the task started with
--      (min_photos_before / min_photos_after, or worker_task_min_photos for reports recorded before them).
--      Where that number is 0, photos are optional and up to 20, as before.
--
-- "No fewer" is already checked by worker_work_reports_guard_update() at the finish. It still accepts more, so a task
-- in progress that already has extra photos can be finished.
-- EFFECT ON EXISTING DATA: none; stored photos stay. The app version before this one keeps working: a photo over the
-- number is refused with its "photo limit" message.
-- Safe to re-run. Rollback: end of file.

BEGIN;

CREATE OR REPLACE FUNCTION public.worker_work_photos_guard_insert()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_status text;
  v_required integer;
  v_limit integer;
BEGIN
  -- Locks the task row so a concurrent finish, or another photo, sees a stable count.
  SELECT r.status, coalesce(CASE NEW.phase WHEN 'before' THEN r.min_photos_before ELSE r.min_photos_after END, public.worker_task_min_photos(r.task_type))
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

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261230235000', 'task_photos_exact') ON CONFLICT DO NOTHING;

COMMIT;

-- Rollback:
--   BEGIN;
--   Run CREATE OR REPLACE FUNCTION public.worker_work_photos_guard_insert from 20261209100000_worker_task_workflow.sql.
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261230235000';
--   COMMIT;
