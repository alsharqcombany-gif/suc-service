-- Past tasks keep the name their type had when they were started.
--
-- Found on 2026-12-09 during browser testing of "Tasks and Evaluations": a
-- task of a type added by the Admin showed the type's current name, so
-- renaming the type rewrote the name on every past task. The user requires
-- historical tasks to keep their original names (as ratings already do).
--
-- worker_work_reports.task_type_names holds a copy of the type's four names
-- (ar, en, hi, ur), taken from worker_task_types when the task is inserted;
-- it never changes afterwards. Built-in types have no stored names (they are
-- translated in the app), so the copy is NULL for them.
--
-- Requires 20261209140000. Apply BEFORE deploying the app version that reads
-- the column. Safe to re-run. Rollback: end of file.

BEGIN;

ALTER TABLE public.worker_work_reports ADD COLUMN IF NOT EXISTS task_type_names jsonb;

-- Copy on insert; keep on update. Never supplied by the app.
CREATE OR REPLACE FUNCTION public.worker_work_reports_type_names_snapshot()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.task_type_names := (SELECT t.names FROM public.worker_task_types t WHERE t.key = NEW.task_type);
  ELSE
    NEW.task_type_names := OLD.task_type_names;
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER worker_work_reports_type_names_snapshot
  BEFORE INSERT OR UPDATE ON public.worker_work_reports
  FOR EACH ROW EXECUTE FUNCTION public.worker_work_reports_type_names_snapshot();
REVOKE ALL ON FUNCTION public.worker_work_reports_type_names_snapshot() FROM PUBLIC, anon, authenticated;

-- Existing tasks of added types get the type's current names (the best
-- record available). Finished tasks are otherwise locked, so the guard
-- trigger and the snapshot trigger are paused for this one-time copy.
ALTER TABLE public.worker_work_reports DISABLE TRIGGER worker_work_reports_guard_update;
ALTER TABLE public.worker_work_reports DISABLE TRIGGER worker_work_reports_type_names_snapshot;
ALTER TABLE public.worker_work_reports DISABLE TRIGGER worker_work_reports_signal_branch;
UPDATE public.worker_work_reports r
SET task_type_names = t.names
FROM public.worker_task_types t
WHERE t.key = r.task_type AND NOT t.builtin AND r.task_type_names IS NULL;
ALTER TABLE public.worker_work_reports ENABLE TRIGGER worker_work_reports_signal_branch;
ALTER TABLE public.worker_work_reports ENABLE TRIGGER worker_work_reports_type_names_snapshot;
ALTER TABLE public.worker_work_reports ENABLE TRIGGER worker_work_reports_guard_update;

COMMIT;

-- Rollback (tasks then show their type's current name again):
--   BEGIN;
--   DROP TRIGGER worker_work_reports_type_names_snapshot ON public.worker_work_reports;
--   DROP FUNCTION public.worker_work_reports_type_names_snapshot();
--   ALTER TABLE public.worker_work_reports DROP COLUMN task_type_names;
--   COMMIT;
