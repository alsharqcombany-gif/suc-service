-- Task assignment from the Admin branch page (إسناد مهمة).
--
-- Requested by the user on 2026-12-09. User decisions:
--   * On the branch page, the Admin assigns a task to a member of the branch
--     team: a Maintenance Supervisor, a Worker, or a Driver.
--   * A task has a description (required), an optional task type (from
--     "Tasks and Evaluations"), the responsible person (required), and an
--     optional backup person who can carry it out if the responsible person
--     is unavailable.
--   * Three statuses: new → in_progress → completed. The responsible or the
--     backup person moves it forward; the Admin sees every task's status.
--   * The task appears on the person's dashboard ("Tasks assigned to me") and
--     as a notification (category "tasks") for the responsible and backup.
--   Not decided (not built): editing, cancelling, or reassigning a task, due
--   dates, and assignment by roles other than Admin.
--
-- Contents:
--   1. assigned_tasks (server-only): the task, its people, and its status
--      history (who started / completed it and when). The type's names are
--      copied at creation (like worker_work_reports.task_type_names); a hidden
--      type cannot be assigned. What the task is never changes; the status
--      only moves forward one step, by the responsible or backup person.
--   2. notifications: category 'tasks' and entity_type 'assigned_task'.
--
-- Access model unchanged: RLS forced, no policies, service_role only; the app
-- authorizes `tasks:assign` (Admin) and `tasks:assigned` (own tasks only).
-- No CHECK constraint calls a function (see 20261209150000).
--
-- Requires 20261209170000. Apply BEFORE deploying the app version that uses
-- the table. Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Assigned tasks ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.assigned_tasks (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id        uuid        NOT NULL REFERENCES public.branches (id) ON DELETE RESTRICT,
  task_type        text        REFERENCES public.worker_task_types (key) ON UPDATE RESTRICT ON DELETE RESTRICT,
  task_type_names  jsonb,
  description      text        NOT NULL CHECK (char_length(description) BETWEEN 2 AND 1000 AND description = btrim(description)),
  assignee_id      uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  backup_id        uuid        REFERENCES auth.users (id) ON DELETE RESTRICT,
  status           text        NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'in_progress', 'completed')),
  created_by       uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  started_at       timestamptz,
  started_by       uuid        REFERENCES auth.users (id) ON DELETE RESTRICT,
  completed_at     timestamptz,
  completed_by     uuid        REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT assigned_tasks_backup_differs CHECK (backup_id IS NULL OR backup_id <> assignee_id),
  CONSTRAINT assigned_tasks_shape CHECK (
    CASE status
      WHEN 'new' THEN started_at IS NULL AND started_by IS NULL AND completed_at IS NULL AND completed_by IS NULL
      WHEN 'in_progress' THEN started_at IS NOT NULL AND started_by IS NOT NULL AND completed_at IS NULL AND completed_by IS NULL
      ELSE started_at IS NOT NULL AND started_by IS NOT NULL AND completed_at IS NOT NULL AND completed_by IS NOT NULL AND completed_at >= started_at
    END
  )
);
CREATE INDEX IF NOT EXISTS assigned_tasks_assignee_idx ON public.assigned_tasks (assignee_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS assigned_tasks_backup_idx ON public.assigned_tasks (backup_id, status, created_at DESC) WHERE backup_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS assigned_tasks_branch_idx ON public.assigned_tasks (branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS assigned_tasks_type_idx ON public.assigned_tasks (task_type) WHERE task_type IS NOT NULL;
CREATE OR REPLACE TRIGGER assigned_tasks_set_updated_at
  BEFORE UPDATE ON public.assigned_tasks FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- On insert: a new task (status new, no history), a visible type, and the type's names copied.
CREATE OR REPLACE FUNCTION public.assigned_tasks_guard_insert()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_hidden boolean;
BEGIN
  IF NEW.status <> 'new' THEN
    RAISE EXCEPTION 'an assigned task starts as new' USING ERRCODE = 'check_violation';
  END IF;
  NEW.task_type_names := NULL;
  IF NEW.task_type IS NOT NULL THEN
    SELECT t.hidden, t.names INTO v_hidden, NEW.task_type_names FROM public.worker_task_types t WHERE t.key = NEW.task_type;
    IF v_hidden THEN
      RAISE EXCEPTION 'task type is hidden' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER assigned_tasks_guard_insert
  BEFORE INSERT ON public.assigned_tasks
  FOR EACH ROW EXECUTE FUNCTION public.assigned_tasks_guard_insert();
REVOKE ALL ON FUNCTION public.assigned_tasks_guard_insert() FROM PUBLIC, anon, authenticated;

-- On update: only the status moves, one step forward, by the responsible or backup person.
CREATE OR REPLACE FUNCTION public.assigned_tasks_guard_update()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF (NEW.id, NEW.branch_id, NEW.task_type, NEW.task_type_names, NEW.description, NEW.assignee_id, NEW.backup_id, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.branch_id, OLD.task_type, OLD.task_type_names, OLD.description, OLD.assignee_id, OLD.backup_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'an assigned task''s details cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT ((OLD.status = 'new' AND NEW.status = 'in_progress') OR (OLD.status = 'in_progress' AND NEW.status = 'completed')) THEN
    RAISE EXCEPTION 'assigned task status can only move new → in_progress → completed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'in_progress' AND NEW.started_by NOT IN (OLD.assignee_id, coalesce(OLD.backup_id, OLD.assignee_id)) THEN
    RAISE EXCEPTION 'only the responsible or backup person can start the task' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'completed' AND (
       (NEW.started_at, NEW.started_by) IS DISTINCT FROM (OLD.started_at, OLD.started_by)
       OR NEW.completed_by NOT IN (OLD.assignee_id, coalesce(OLD.backup_id, OLD.assignee_id))) THEN
    RAISE EXCEPTION 'only the responsible or backup person can complete the task' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER assigned_tasks_guard_update
  BEFORE UPDATE ON public.assigned_tasks
  FOR EACH ROW EXECUTE FUNCTION public.assigned_tasks_guard_update();
REVOKE ALL ON FUNCTION public.assigned_tasks_guard_update() FROM PUBLIC, anon, authenticated;

ALTER TABLE public.assigned_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assigned_tasks FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.assigned_tasks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.assigned_tasks TO service_role;
REVOKE DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.assigned_tasks FROM service_role;

-- ── 2. Notifications about assigned tasks ───────────────────────────────────
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_category_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_category_check CHECK (category IN ('maintenance', 'workshop', 'parts', 'trips', 'approvals', 'tasks'));
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_entity_type_check CHECK (entity_type IN ('branch', 'vehicle', 'maintenance_card', 'trip', 'support_ticket', 'assigned_task'));

COMMIT;

-- Rollback (assigned tasks and their notifications are lost):
--   BEGIN;
--   DELETE FROM public.notifications WHERE category = 'tasks' OR entity_type = 'assigned_task';
--   ALTER TABLE public.notifications DROP CONSTRAINT notifications_category_check,
--     ADD CONSTRAINT notifications_category_check CHECK (category IN ('maintenance', 'workshop', 'parts', 'trips', 'approvals'));
--   ALTER TABLE public.notifications DROP CONSTRAINT notifications_entity_type_check,
--     ADD CONSTRAINT notifications_entity_type_check CHECK (entity_type IN ('branch', 'vehicle', 'maintenance_card', 'trip', 'support_ticket'));
--   DROP TABLE public.assigned_tasks;
--   DROP FUNCTION public.assigned_tasks_guard_update();
--   DROP FUNCTION public.assigned_tasks_guard_insert();
--   COMMIT;
