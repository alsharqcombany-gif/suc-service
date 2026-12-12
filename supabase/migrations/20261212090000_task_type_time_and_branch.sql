-- Allotted time and branch per task type.
--
-- Requested by the user on 2026-12-12. User decisions:
--   * "Time allotted for the task": a target in minutes per type (optional).
--     Workers see it when they start the task; Follow-up sees whether the task
--     finished on time or late. A task is never blocked or ended because of it.
--   * "Branch": a type is shown in every branch (NULL) or only in one branch;
--     only that branch's Workers can choose it and it can only be assigned in
--     that branch. Built-in types get both settings too.
--
-- Contents:
--   1. worker_task_types.allotted_minutes (1–1440, NULL = no target) and
--      worker_task_types.branch_id (NULL = all branches). Deleting a branch
--      that a type is limited to is refused (RESTRICT), so a type never
--      silently becomes visible everywhere.
--   2. worker_work_reports.allotted_minutes: copied from the type when the
--      task starts (like task_type_names and the photo minimums) and never
--      changed afterwards, so editing a type never moves a task between
--      "on time" and "late". NULL on tasks started before this migration or
--      whose type had no target.
--
-- The branch rule is enforced by the app server (the Worker's branch is held
-- in Auth app_metadata, which SQL here does not read).
--
-- Requires 20261209180000. Apply BEFORE deploying the app version that reads
-- these columns. Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Per type ─────────────────────────────────────────────────────────────
ALTER TABLE public.worker_task_types
  ADD COLUMN IF NOT EXISTS allotted_minutes smallint,
  ADD COLUMN IF NOT EXISTS branch_id uuid REFERENCES public.branches (id) ON DELETE RESTRICT;
ALTER TABLE public.worker_task_types DROP CONSTRAINT IF EXISTS worker_task_types_allotted_minutes;
ALTER TABLE public.worker_task_types
  ADD CONSTRAINT worker_task_types_allotted_minutes CHECK (allotted_minutes IS NULL OR allotted_minutes BETWEEN 1 AND 1440);
CREATE INDEX IF NOT EXISTS worker_task_types_branch_id_idx ON public.worker_task_types (branch_id) WHERE branch_id IS NOT NULL;

-- ── 2. Copied onto each task at start ───────────────────────────────────────
ALTER TABLE public.worker_work_reports
  ADD COLUMN IF NOT EXISTS allotted_minutes smallint;

-- Same as 20261209170000 plus allotted_minutes.
CREATE OR REPLACE FUNCTION public.worker_work_reports_type_names_snapshot()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT t.names, t.min_photos_before, t.min_photos_after, t.allotted_minutes
      INTO NEW.task_type_names, NEW.min_photos_before, NEW.min_photos_after, NEW.allotted_minutes
      FROM public.worker_task_types t WHERE t.key = NEW.task_type;
    IF NOT FOUND THEN
      NEW.task_type_names := NULL;
      NEW.min_photos_before := NULL;
      NEW.min_photos_after := NULL;
      NEW.allotted_minutes := NULL;
    END IF;
  ELSE
    NEW.task_type_names := OLD.task_type_names;
    NEW.min_photos_before := OLD.min_photos_before;
    NEW.min_photos_after := OLD.min_photos_after;
    NEW.allotted_minutes := OLD.allotted_minutes;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_type_names_snapshot() FROM PUBLIC, anon, authenticated;

COMMIT;

-- Rollback:
--   BEGIN;
--   restore worker_work_reports_type_names_snapshot() from 20261209170000;
--   ALTER TABLE public.worker_work_reports DROP COLUMN allotted_minutes;
--   DROP INDEX IF EXISTS public.worker_task_types_branch_id_idx;
--   ALTER TABLE public.worker_task_types DROP CONSTRAINT worker_task_types_allotted_minutes,
--     DROP COLUMN allotted_minutes, DROP COLUMN branch_id;
--   COMMIT;
