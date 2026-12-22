-- Holds on assigned tasks, and a start time set by the Admin.
--
-- Requested by the user on 2026-12-22 (decisions confirmed the same day):
--   1. Hold: the person carrying out an assigned task (Worker, Driver or
--      Maintenance Supervisor; the one who started it, only while it is in
--      progress) may put it on hold, with a reason, for 15 minutes or open-ended.
--      Same approval rules as the Workers' holds (20261220150000/20261220190000):
--      the first 15 minutes on a task need nobody; any further 15 minutes and
--      every open-ended hold are approved by the Admin or Follow-up. An open-ended
--      hold lasts until the person resumes. A task on hold cannot be completed.
--      The due date never moves (late rules unchanged); the person stays on their
--      task (the active-task lock is unchanged).
--      Replaces the rule of 20261220190000 that an assigned task is never paused.
--   2. Start time (optional): the task cannot be accepted or started before it.
--      A task that needs acceptance waits, like a task assigned off shift, and is
--      offered (10 minutes to accept) once the time has come and the person is
--      Working. Without a start time nothing changes.
--
-- Contents:
--   1. assigned_tasks.scheduled_at; guard_insert, guard_update, assigned_task_accept,
--      task_offer_monitor_run
--   2. work_task_holds.assigned_task_id (report_id becomes optional: one of the two);
--      assigned_task_paused(), assigned_task_hold_add(), assigned_task_hold_resume();
--      work_hold_decide() also decides these; completing a task drops its requests
--
-- The Workers' own holds are unchanged: every function keeps its body for them.
-- Access model unchanged: RLS forced, no policies, service_role only; the app
-- authorizes every call (`tasks:assigned`, `work:hold-decide`).
-- EFFECT ON EXISTING DATA: none. New columns are NULL for every existing row; no
-- row is updated or deleted. Apply BEFORE deploying the app version that uses it.
-- Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 0. Holds table: first, so the functions below can read the new column ──
-- A hold belongs to a Worker's own task (report_id) or to an assigned task, never both.
ALTER TABLE public.work_task_holds ALTER COLUMN report_id DROP NOT NULL;
ALTER TABLE public.work_task_holds
  ADD COLUMN IF NOT EXISTS assigned_task_id uuid REFERENCES public.assigned_tasks (id) ON DELETE CASCADE;
ALTER TABLE public.work_task_holds DROP CONSTRAINT IF EXISTS work_task_holds_one_task;
ALTER TABLE public.work_task_holds ADD CONSTRAINT work_task_holds_one_task
  CHECK (num_nonnulls(report_id, assigned_task_id) = 1
    AND (assigned_task_id IS NULL OR (priority_report_id IS NULL AND priority_task_id IS NULL)));
CREATE UNIQUE INDEX IF NOT EXISTS work_task_holds_assigned_one_free ON public.work_task_holds (assigned_task_id, worker_id)
  WHERE assigned_task_id IS NOT NULL AND NOT needs_approval;
CREATE UNIQUE INDEX IF NOT EXISTS work_task_holds_assigned_one_request ON public.work_task_holds (assigned_task_id)
  WHERE assigned_task_id IS NOT NULL AND status = 'requested';
CREATE INDEX IF NOT EXISTS work_task_holds_assigned_idx ON public.work_task_holds (assigned_task_id) WHERE assigned_task_id IS NOT NULL;


-- ── 1. Start time ───────────────────────────────────────────────────────────
ALTER TABLE public.assigned_tasks ADD COLUMN IF NOT EXISTS scheduled_at timestamptz;
ALTER TABLE public.assigned_tasks DROP CONSTRAINT IF EXISTS assigned_tasks_scheduled_shape;
ALTER TABLE public.assigned_tasks ADD CONSTRAINT assigned_tasks_scheduled_shape
  CHECK (scheduled_at IS NULL OR (scheduled_at > created_at AND (due_at IS NULL OR due_at > scheduled_at)));
CREATE INDEX IF NOT EXISTS assigned_tasks_scheduled_idx ON public.assigned_tasks (scheduled_at) WHERE scheduled_at IS NOT NULL AND status = 'new';

-- As in 20261220150000, plus: a task that starts later waits (like one assigned off shift).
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
  NEW.accepted_at := NULL;
  NEW.accepted_by := NULL;
  NEW.awaits_shift := NEW.accept_by IS NOT NULL
    AND (NOT public.person_working(NEW.assignee_id) OR coalesce(NEW.scheduled_at > now(), false));
  IF NEW.accept_by IS NOT NULL THEN
    NEW.accept_by := CASE WHEN NEW.awaits_shift THEN NULL ELSE now() + interval '10 minutes' END;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.assigned_tasks_guard_insert() FROM PUBLIC, anon, authenticated;

-- Whether the task is on hold right now.
CREATE OR REPLACE FUNCTION public.assigned_task_paused(p_task uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.work_task_holds h WHERE h.assigned_task_id = p_task AND h.status = 'granted' AND h.ended_at IS NULL AND (h.ends_at IS NULL OR h.ends_at > now()));
$$;

-- As in 20261220190000, plus: the start time is a fixed detail and no start before
-- it (`suc:not_yet`); a task on hold is not completed (`suc:on_hold`).
CREATE OR REPLACE FUNCTION public.assigned_tasks_guard_update()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF (NEW.id, NEW.branch_id, NEW.task_type, NEW.task_type_names, NEW.description, NEW.created_by, NEW.created_at, NEW.vehicle_id, NEW.maintenance_card_id, NEW.due_at, NEW.multi_day_maintenance, NEW.duration_minutes, NEW.scheduled_at)
     IS DISTINCT FROM
     (OLD.id, OLD.branch_id, OLD.task_type, OLD.task_type_names, OLD.description, OLD.created_by, OLD.created_at, OLD.vehicle_id, OLD.maintenance_card_id, OLD.due_at, OLD.multi_day_maintenance, OLD.duration_minutes, OLD.scheduled_at) THEN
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

-- As in 20261220190000, plus 'scheduled' (its start time has not come) besides 'waiting' (shift).
CREATE OR REPLACE FUNCTION public.assigned_task_accept(p_task uuid, p_actor uuid)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_task public.assigned_tasks%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('suc-task-offers'));
  SELECT * INTO v_task FROM public.assigned_tasks WHERE id = p_task FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_task.assignee_id <> p_actor THEN
    RETURN CASE WHEN EXISTS (SELECT 1 FROM public.assigned_task_offers WHERE task_id = p_task AND user_id = p_actor) THEN 'expired' ELSE 'not_found' END;
  END IF;
  IF v_task.status <> 'new' THEN RETURN 'moved'; END IF;
  IF v_task.awaits_shift THEN RETURN CASE WHEN v_task.scheduled_at > now() THEN 'scheduled' ELSE 'waiting' END; END IF;
  IF v_task.accept_by IS NULL OR v_task.accepted_at IS NOT NULL THEN RETURN 'accepted'; END IF;
  IF public.assigned_task_lapse(p_task, now()) THEN RETURN 'expired'; END IF;
  BEGIN
    -- One person's starts run one at a time (the same lock as active_task_guard).
    PERFORM pg_advisory_xact_lock(hashtext('suc-active-task'), hashtext(p_actor::text));
    -- A task with a time set by the Admin goes first: the person's own task pauses for that long.
    IF v_task.duration_minutes IS NOT NULL THEN
      INSERT INTO public.work_task_holds (report_id, worker_id, reason, needs_approval, status, started_at, ends_at, planned_minutes, priority_task_id)
      SELECT r.id, p_actor, btrim(left(v_task.description, 500)), false, 'granted', now(), now() + make_interval(mins => v_task.duration_minutes), v_task.duration_minutes, p_task
        FROM public.worker_work_reports r
       WHERE r.worker_id = p_actor AND r.status = 'in_progress' AND r.interrupts IS NULL
         AND NOT public.work_report_paused(r.id) AND NOT public.work_priority_open(r.id);
    END IF;
    PERFORM public.active_task_guard(p_actor, p_task);
  EXCEPTION WHEN raise_exception THEN
    RETURN 'busy';
  END;
  UPDATE public.assigned_task_offers SET status = 'accepted', resolved_at = now() WHERE task_id = p_task AND status = 'pending';
  PERFORM set_config('suc.task_offer', 'on', true);
  UPDATE public.assigned_tasks SET accepted_at = now(), accepted_by = p_actor WHERE id = p_task;
  PERFORM set_config('suc.task_offer', '', true);
  RETURN 'accepted';
END;
$$;
REVOKE ALL ON FUNCTION public.assigned_task_accept(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assigned_task_accept(uuid, uuid) TO service_role;

-- As in 20261220150000, plus: a waiting task is offered only once its start time has come.
CREATE OR REPLACE FUNCTION public.task_offer_monitor_run(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_id uuid;
  v_person uuid;
  v_scheduled timestamptz;
  v_moved integer := 0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('suc-task-offers')) THEN RETURN 0; END IF;
  FOR v_id, v_person, v_scheduled IN
    SELECT id, assignee_id, scheduled_at FROM public.assigned_tasks WHERE awaits_shift ORDER BY created_at, id FOR UPDATE
  LOOP
    CONTINUE WHEN v_scheduled > p_now OR NOT public.person_working(v_person, p_now);
    INSERT INTO public.assigned_task_offers (task_id, user_id, position, offered_at, expires_at, was_available)
    VALUES (v_id, v_person, 1, p_now, p_now + interval '10 minutes', NOT public.person_busy(v_person, v_id, p_now));
    PERFORM set_config('suc.task_offer', 'on', true);
    UPDATE public.assigned_tasks SET awaits_shift = false, accept_by = p_now + interval '10 minutes' WHERE id = v_id;
    PERFORM set_config('suc.task_offer', '', true);
  END LOOP;
  FOR v_id IN
    SELECT id FROM public.assigned_tasks
    WHERE status = 'new' AND accept_by IS NOT NULL AND accepted_at IS NULL AND accept_by <= p_now
    ORDER BY accept_by, id
  LOOP
    IF public.assigned_task_lapse(v_id, p_now) THEN v_moved := v_moved + 1; END IF;
  END LOOP;
  RETURN v_moved;
END;
$$;
REVOKE ALL ON FUNCTION public.task_offer_monitor_run(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.task_offer_monitor_run(timestamptz) TO service_role;

-- ── 2. Holds on assigned tasks ──────────────────────────────────────────────
REVOKE ALL ON FUNCTION public.assigned_task_paused(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assigned_task_paused(uuid) TO service_role;

-- The person carrying out the task puts it on hold. Returns 'granted' (the first 15
-- minutes) or 'requested' (any further 15 minutes, and every open-ended hold).
CREATE OR REPLACE FUNCTION public.assigned_task_hold_add(p_task uuid, p_actor uuid, p_reason text, p_open_ended boolean DEFAULT false)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_task public.assigned_tasks%ROWTYPE;
  v_free boolean;
  v_reason text := btrim(coalesce(p_reason, ''));
BEGIN
  IF char_length(v_reason) NOT BETWEEN 2 AND 500 THEN RAISE EXCEPTION 'suc:reason' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO v_task FROM public.assigned_tasks WHERE id = p_task FOR UPDATE;
  -- Only the person who started it, and only their own task (responsible or backup).
  IF NOT FOUND OR v_task.started_by IS DISTINCT FROM p_actor OR p_actor NOT IN (v_task.assignee_id, coalesce(v_task.backup_id, v_task.assignee_id)) THEN
    RAISE EXCEPTION 'suc:not_found' USING ERRCODE = 'P0001';
  END IF;
  IF v_task.status <> 'in_progress' THEN RAISE EXCEPTION 'suc:not_active' USING ERRCODE = 'P0001'; END IF;
  IF public.assigned_task_paused(p_task) THEN RAISE EXCEPTION 'suc:on_hold' USING ERRCODE = 'P0001'; END IF;
  IF EXISTS (SELECT 1 FROM public.work_task_holds WHERE assigned_task_id = p_task AND status = 'requested') THEN
    RAISE EXCEPTION 'suc:pending' USING ERRCODE = 'P0001';
  END IF;
  v_free := NOT coalesce(p_open_ended, false)
    AND NOT EXISTS (SELECT 1 FROM public.work_task_holds WHERE assigned_task_id = p_task AND worker_id = p_actor AND NOT needs_approval);
  INSERT INTO public.work_task_holds (assigned_task_id, worker_id, reason, needs_approval, open_ended, status, started_at, ends_at)
  VALUES (p_task, p_actor, v_reason, NOT v_free, coalesce(p_open_ended, false), CASE WHEN v_free THEN 'granted' ELSE 'requested' END,
          CASE WHEN v_free THEN now() END, CASE WHEN v_free THEN now() + interval '15 minutes' END);
  RETURN CASE WHEN v_free THEN 'granted' ELSE 'requested' END;
END;
$$;
REVOKE ALL ON FUNCTION public.assigned_task_hold_add(uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assigned_task_hold_add(uuid, uuid, text, boolean) TO service_role;

-- The person resumes: ends their running hold (15 minutes or open-ended). False when none was running.
CREATE OR REPLACE FUNCTION public.assigned_task_hold_resume(p_task uuid, p_actor uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.assigned_tasks WHERE id = p_task FOR UPDATE;
  UPDATE public.work_task_holds SET ended_at = now()
   WHERE assigned_task_id = p_task AND worker_id = p_actor AND status = 'granted' AND ended_at IS NULL AND (ends_at IS NULL OR ends_at > now());
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.assigned_task_hold_resume(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assigned_task_hold_resume(uuid, uuid) TO service_role;

-- As in 20261220190000 for a Worker's own task. For an assigned task: the task first,
-- then the hold; it must still be in progress; an approved open-ended hold has no end
-- (until the person resumes), 15 minutes otherwise.
CREATE OR REPLACE FUNCTION public.work_hold_decide(p_hold uuid, p_actor uuid, p_approve boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_report uuid;
  v_task uuid;
  v_status text;
  v_hold public.work_task_holds%ROWTYPE;
  v_linked boolean;
BEGIN
  -- The task first, then the pause: the same order as adding one and finishing the task.
  SELECT report_id, assigned_task_id INTO v_report, v_task FROM public.work_task_holds WHERE id = p_hold;
  IF NOT FOUND OR p_approve IS NULL THEN RAISE EXCEPTION 'suc:not_found' USING ERRCODE = 'P0001'; END IF;

  IF v_task IS NOT NULL THEN
    SELECT status INTO v_status FROM public.assigned_tasks WHERE id = v_task FOR UPDATE;
    SELECT * INTO v_hold FROM public.work_task_holds WHERE id = p_hold FOR UPDATE;
    IF v_hold.status <> 'requested' THEN RAISE EXCEPTION 'suc:decided' USING ERRCODE = 'P0001'; END IF;
    IF v_hold.worker_id = p_actor THEN RAISE EXCEPTION 'suc:own_request' USING ERRCODE = 'P0001'; END IF;
    IF p_approve AND v_status IS DISTINCT FROM 'in_progress' THEN RAISE EXCEPTION 'suc:not_active' USING ERRCODE = 'P0001'; END IF;
    IF p_approve THEN
      UPDATE public.work_task_holds SET ended_at = now()
       WHERE assigned_task_id = v_task AND status = 'granted' AND ended_at IS NULL AND (ends_at IS NULL OR ends_at > now());
    END IF;
    UPDATE public.work_task_holds
       SET status = CASE WHEN p_approve THEN 'granted' ELSE 'rejected' END, decided_by = p_actor, decided_at = now(),
           started_at = CASE WHEN p_approve THEN now() END,
           ends_at = CASE WHEN p_approve AND NOT open_ended THEN now() + interval '15 minutes' END
     WHERE id = p_hold;
    RETURN;
  END IF;

  PERFORM 1 FROM public.worker_work_reports WHERE id = v_report FOR UPDATE;
  SELECT * INTO v_hold FROM public.work_task_holds WHERE id = p_hold FOR UPDATE;
  IF v_hold.status <> 'requested' THEN RAISE EXCEPTION 'suc:decided' USING ERRCODE = 'P0001'; END IF;
  IF v_hold.worker_id = p_actor THEN RAISE EXCEPTION 'suc:own_request' USING ERRCODE = 'P0001'; END IF;
  v_linked := v_hold.priority_report_id IS NOT NULL OR v_hold.priority_task_id IS NOT NULL;
  IF p_approve THEN
    -- A request made before the Admin's own task came in between waits for that task.
    IF NOT v_linked AND (public.work_report_paused(v_report) OR public.work_priority_open(v_report)) THEN RAISE EXCEPTION 'suc:on_hold' USING ERRCODE = 'P0001'; END IF;
    -- More time replaces what is left of the running pause.
    UPDATE public.work_task_holds SET ended_at = now()
     WHERE report_id = v_report AND status = 'granted' AND ended_at IS NULL AND (ends_at IS NULL OR ends_at > now());
  END IF;
  UPDATE public.work_task_holds
     SET status = CASE WHEN p_approve THEN 'granted' ELSE 'rejected' END, decided_by = p_actor, decided_at = now(),
         started_at = CASE WHEN p_approve THEN now() END,
         ends_at = CASE WHEN p_approve AND NOT (open_ended AND v_linked) THEN now() + interval '15 minutes' END
   WHERE id = p_hold;
END;
$$;
REVOKE ALL ON FUNCTION public.work_hold_decide(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.work_hold_decide(uuid, uuid, boolean) TO service_role;

-- As in 20261220190000, plus: a completed task drops its own hold requests.
CREATE OR REPLACE FUNCTION public.assigned_tasks_resume_paused()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.work_task_holds SET ended_at = now()
   WHERE priority_task_id = NEW.id AND status = 'granted' AND ended_at IS NULL AND (ends_at IS NULL OR ends_at > now());
  UPDATE public.work_task_holds SET status = 'cancelled' WHERE priority_task_id = NEW.id AND status = 'requested';
  UPDATE public.work_task_holds SET status = 'cancelled' WHERE assigned_task_id = NEW.id AND status = 'requested';
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.assigned_tasks_resume_paused() FROM PUBLIC, anon, authenticated;

COMMIT;

-- Rollback (start times and holds on assigned tasks are lost):
--   BEGIN;
--   DELETE FROM public.work_task_holds WHERE assigned_task_id IS NOT NULL;
--   DROP FUNCTION public.assigned_task_hold_add(uuid, uuid, text, boolean), public.assigned_task_hold_resume(uuid, uuid);
--   re-create work_hold_decide, assigned_tasks_resume_paused, assigned_tasks_guard_update and assigned_task_accept
--     from 20261220190000, assigned_tasks_guard_insert and task_offer_monitor_run from 20261220150000;
--   DROP FUNCTION public.assigned_task_paused(uuid);
--   DROP INDEX public.work_task_holds_assigned_one_free, public.work_task_holds_assigned_one_request, public.work_task_holds_assigned_idx;
--   ALTER TABLE public.work_task_holds DROP CONSTRAINT work_task_holds_one_task, DROP COLUMN assigned_task_id;
--   ALTER TABLE public.work_task_holds ALTER COLUMN report_id SET NOT NULL;
--   DROP INDEX public.assigned_tasks_scheduled_idx;
--   ALTER TABLE public.assigned_tasks DROP CONSTRAINT assigned_tasks_scheduled_shape, DROP COLUMN scheduled_at;
--   COMMIT;
