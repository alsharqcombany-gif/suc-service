-- An optional location on assigned tasks.
--
-- Requested by the user on 2026-12-23: when assigning a task the Admin may choose
-- a place on the map; the responsible and backup person open it in maps.
--
--   1. assigned_tasks.location_lat / location_lng: both set or both NULL, in range
--   2. assigned_tasks_guard_update: as in 20261222170000, plus the location among
--      the details that never change after assignment
--
-- Access model unchanged: RLS forced, no policies, service_role only.
-- EFFECT ON EXISTING DATA: none (new columns are NULL for every existing row).
-- Apply BEFORE deploying the app version that uses it. Safe to re-run.

BEGIN;

ALTER TABLE public.assigned_tasks
  ADD COLUMN IF NOT EXISTS location_lat double precision,
  ADD COLUMN IF NOT EXISTS location_lng double precision;
ALTER TABLE public.assigned_tasks DROP CONSTRAINT IF EXISTS assigned_tasks_location_shape;
ALTER TABLE public.assigned_tasks ADD CONSTRAINT assigned_tasks_location_shape
  CHECK (num_nonnulls(location_lat, location_lng) = 0
    OR (num_nonnulls(location_lat, location_lng) = 2 AND location_lat BETWEEN -85 AND 85 AND location_lng BETWEEN -180 AND 180));

CREATE OR REPLACE FUNCTION public.assigned_tasks_guard_update()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF (NEW.id, NEW.branch_id, NEW.task_type, NEW.task_type_names, NEW.description, NEW.created_by, NEW.created_at, NEW.vehicle_id, NEW.maintenance_card_id, NEW.due_at, NEW.multi_day_maintenance, NEW.duration_minutes, NEW.scheduled_at, NEW.location_lat, NEW.location_lng)
     IS DISTINCT FROM
     (OLD.id, OLD.branch_id, OLD.task_type, OLD.task_type_names, OLD.description, OLD.created_by, OLD.created_at, OLD.vehicle_id, OLD.maintenance_card_id, OLD.due_at, OLD.multi_day_maintenance, OLD.duration_minutes, OLD.scheduled_at, OLD.location_lat, OLD.location_lng) THEN
    RAISE EXCEPTION 'an assigned task''s details cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF coalesce(current_setting('suc.task_offer', true), '') = 'on' THEN
    IF OLD.status <> 'new' OR NEW.status <> 'new' OR OLD.accepted_at IS NOT NULL THEN
      RAISE EXCEPTION 'only a task nobody accepted can be accepted or reassigned' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.assignee_id, NEW.backup_id, NEW.accept_by, NEW.accepted_at, NEW.accepted_by, NEW.awaits_shift)
     IS DISTINCT FROM
     (OLD.assignee_id, OLD.backup_id, OLD.accept_by, OLD.accepted_at, OLD.accepted_by, OLD.awaits_shift) THEN
    RAISE EXCEPTION 'an assigned task''s people cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF NOT ((OLD.status = 'new' AND NEW.status = 'in_progress') OR (OLD.status = 'in_progress' AND NEW.status = 'completed')) THEN
    RAISE EXCEPTION 'assigned task status can only move new → in_progress → completed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'in_progress' THEN
    IF NEW.started_by NOT IN (OLD.assignee_id, coalesce(OLD.backup_id, OLD.assignee_id)) THEN
      RAISE EXCEPTION 'only the responsible or backup person can start the task' USING ERRCODE = 'check_violation';
    END IF;
    IF OLD.scheduled_at > now() THEN
      RAISE EXCEPTION 'suc:not_yet' USING ERRCODE = 'P0001';
    END IF;
    IF (OLD.accept_by IS NOT NULL OR OLD.awaits_shift) AND OLD.accepted_at IS NULL THEN
      IF NEW.started_by = OLD.assignee_id THEN
        RAISE EXCEPTION 'the task must be accepted before it is started' USING ERRCODE = 'check_violation';
      END IF;
      -- The backup person stepped in: starting is accepting.
      NEW.accept_by := coalesce(OLD.accept_by, now());
      NEW.awaits_shift := false;
      NEW.accepted_at := now();
      NEW.accepted_by := NEW.started_by;
    END IF;
    PERFORM public.active_task_guard(NEW.started_by, NEW.id);
  END IF;
  IF NEW.status = 'completed' AND (
       (NEW.started_at, NEW.started_by) IS DISTINCT FROM (OLD.started_at, OLD.started_by)
       OR NEW.completed_by NOT IN (OLD.assignee_id, coalesce(OLD.backup_id, OLD.assignee_id))) THEN
    RAISE EXCEPTION 'only the responsible or backup person can complete the task' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.status = 'completed' AND public.assigned_task_paused(OLD.id) THEN
    RAISE EXCEPTION 'suc:on_hold' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.assigned_tasks_guard_update() FROM PUBLIC, anon, authenticated;

COMMIT;

-- Rollback (task locations are lost):
--   BEGIN;
--   re-create assigned_tasks_guard_update from 20261222170000;
--   ALTER TABLE public.assigned_tasks DROP CONSTRAINT assigned_tasks_location_shape,
--     DROP COLUMN location_lat, DROP COLUMN location_lng;
--   COMMIT;
