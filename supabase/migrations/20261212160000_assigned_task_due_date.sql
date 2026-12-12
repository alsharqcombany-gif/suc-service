-- Due date for assigned tasks (موعد التسليم).
--
-- Requested by the user on 2026-12-12 (notifications and alerts). User
-- decision: the Admin may set an optional due date and time when assigning a
-- task; a task not completed by then is late, and the Admin who assigned it
-- (and the responsible and backup person) are alerted in their notifications.
-- Starting and completing a task now also notify the person who assigned it
-- (app inserts into public.notifications, category 'tasks'; no schema change).
--
-- Contents:
--   1. assigned_tasks.due_at (nullable: existing tasks and tasks without a
--      due date have none). It must be after the assignment time. Like every
--      other detail of a task it never changes after assignment.
--   2. assigned_tasks_guard_update: due_at added to the fixed details
--      (otherwise identical to 20261210170000).
--   3. A partial index for the "late open tasks" query.
--
-- No backfill, no change to existing rows. Access model unchanged (RLS
-- forced, no policies, service_role only). Apply BEFORE deploying the app
-- version that reads the column (until then the assign dialog and the
-- notifications feed fail to load tasks). Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Column ──────────────────────────────────────────────────────────────
ALTER TABLE public.assigned_tasks
  ADD COLUMN IF NOT EXISTS due_at timestamptz;

ALTER TABLE public.assigned_tasks DROP CONSTRAINT IF EXISTS assigned_tasks_due_after_creation;
ALTER TABLE public.assigned_tasks
  ADD CONSTRAINT assigned_tasks_due_after_creation CHECK (due_at IS NULL OR due_at > created_at);

-- ── 2. The due date is a fixed detail ──────────────────────────────────────
CREATE OR REPLACE FUNCTION public.assigned_tasks_guard_update()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF (NEW.id, NEW.branch_id, NEW.task_type, NEW.task_type_names, NEW.description, NEW.assignee_id, NEW.backup_id, NEW.created_by, NEW.created_at, NEW.vehicle_id, NEW.maintenance_card_id, NEW.due_at)
     IS DISTINCT FROM
     (OLD.id, OLD.branch_id, OLD.task_type, OLD.task_type_names, OLD.description, OLD.assignee_id, OLD.backup_id, OLD.created_by, OLD.created_at, OLD.vehicle_id, OLD.maintenance_card_id, OLD.due_at) THEN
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
REVOKE ALL ON FUNCTION public.assigned_tasks_guard_update() FROM PUBLIC, anon, authenticated;

-- ── 3. Late open tasks ─────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS assigned_tasks_open_due_idx
  ON public.assigned_tasks (due_at)
  WHERE due_at IS NOT NULL AND status <> 'completed';

COMMIT;

-- Rollback (due dates are lost):
--   BEGIN;
--   re-create assigned_tasks_guard_update from 20261210170000;
--   DROP INDEX IF EXISTS public.assigned_tasks_open_due_idx;
--   ALTER TABLE public.assigned_tasks DROP CONSTRAINT IF EXISTS assigned_tasks_due_after_creation,
--     DROP COLUMN IF EXISTS due_at;
--   COMMIT;
