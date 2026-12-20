-- Higher-priority tasks: what a pause of a Worker's task is for.
--
-- Requested by the user on 2026-12-20, clarifying the holds of 20261220150000: a
-- pause is not a break. It lets the Worker do a task of higher priority:
--   * The Worker gives a reason and chooses 15 minutes or an open-ended time. The
--     first 15 minutes on a task need nobody; anything after that, and every
--     open-ended time, is approved by the Admin or the Follow-up Department.
--   * The first task is locked and its time stops; one new task may be started.
--   * The first task resumes by itself: after the 15 minutes, or as soon as the new
--     task is finished or cancelled.
--   * A task the Admin assigns with a time (duration_minutes) pauses the Worker's own
--     task for that long when they accept it; no approval is needed.
--   * An open-ended pause whose new task was not started ends after 15 minutes, so
--     that a task is never left paused for nothing.
-- It also allows the description and notes of a task in progress to be corrected.
--
-- Contents:
--   1. work_task_holds: open_ended, planned_minutes, priority_report_id, priority_task_id
--   2. worker_work_reports.interrupts: the paused task a new one goes before; at most
--      one ordinary and one higher-priority task in progress per Worker
--   3. work_hold_add(..., p_open_ended), work_hold_decide(), work_hold_resume()
--   4. assigned_tasks.duration_minutes, assigned_task_accept()
--
-- Access model unchanged: RLS forced, no policies, service_role only.
-- EFFECT ON EXISTING DATA: none; every existing row keeps its values, new columns
-- take their defaults. Apply BEFORE deploying the app version that uses it.
-- Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Pauses ───────────────────────────────────────────────────────────────
ALTER TABLE public.assigned_tasks
  ADD COLUMN IF NOT EXISTS duration_minutes integer CHECK (duration_minutes BETWEEN 5 AND 1440);
ALTER TABLE public.worker_work_reports
  ADD COLUMN IF NOT EXISTS interrupts uuid REFERENCES public.worker_work_reports (id) ON DELETE SET NULL;
ALTER TABLE public.work_task_holds
  -- Until the higher-priority task is finished; ends_at is then NULL once that task started.
  ADD COLUMN IF NOT EXISTS open_ended         boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS planned_minutes    integer NOT NULL DEFAULT 15 CHECK (planned_minutes BETWEEN 5 AND 1440),
  -- What goes first: the Worker's new task, or a task the Admin assigned.
  ADD COLUMN IF NOT EXISTS priority_report_id uuid REFERENCES public.worker_work_reports (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS priority_task_id   uuid REFERENCES public.assigned_tasks (id) ON DELETE SET NULL;
ALTER TABLE public.work_task_holds
  DROP CONSTRAINT IF EXISTS work_task_holds_granted, DROP CONSTRAINT IF EXISTS work_task_holds_length, DROP CONSTRAINT IF EXISTS work_task_holds_ended;
ALTER TABLE public.work_task_holds
  ADD CONSTRAINT work_task_holds_granted CHECK ((status = 'granted') = (started_at IS NOT NULL)
    AND CASE WHEN started_at IS NULL THEN ends_at IS NULL ELSE open_ended OR ends_at IS NOT NULL END),
  ADD CONSTRAINT work_task_holds_length CHECK (ends_at IS NULL OR ends_at = started_at + planned_minutes * interval '1 minute'),
  ADD CONSTRAINT work_task_holds_ended CHECK (ended_at IS NULL OR (started_at IS NOT NULL AND ended_at >= started_at AND (ends_at IS NULL OR ended_at <= ends_at)));
DROP INDEX IF EXISTS public.work_task_holds_one_free;
CREATE UNIQUE INDEX work_task_holds_one_free ON public.work_task_holds (report_id, worker_id) WHERE NOT needs_approval AND priority_task_id IS NULL;
CREATE INDEX IF NOT EXISTS work_task_holds_priority_report_idx ON public.work_task_holds (priority_report_id) WHERE priority_report_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS work_task_holds_priority_task_idx ON public.work_task_holds (priority_task_id) WHERE priority_task_id IS NOT NULL;

-- Whether a task is paused right now.
CREATE OR REPLACE FUNCTION public.work_report_paused(p_report uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.work_task_holds h WHERE h.report_id = p_report AND h.status = 'granted' AND h.ended_at IS NULL AND (h.ends_at IS NULL OR h.ends_at > now()));
$$;
REVOKE ALL ON FUNCTION public.work_report_paused(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.work_report_paused(uuid) TO service_role;

-- Whether the higher-priority task a task was paused for is still open (also after the pause ran out).
CREATE OR REPLACE FUNCTION public.work_priority_open(p_report uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.worker_work_reports r WHERE r.interrupts = p_report AND r.status = 'in_progress')
      OR EXISTS (SELECT 1 FROM public.work_task_holds h JOIN public.assigned_tasks a ON a.id = h.priority_task_id WHERE h.report_id = p_report AND a.status <> 'completed');
$$;
REVOKE ALL ON FUNCTION public.work_priority_open(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.work_priority_open(uuid) TO service_role;

-- ── 2. Two tasks at most ────────────────────────────────────────────────────
DROP INDEX IF EXISTS public.worker_work_reports_one_active_idx;
CREATE UNIQUE INDEX worker_work_reports_one_active_idx ON public.worker_work_reports (worker_id) WHERE status = 'in_progress' AND interrupts IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS worker_work_reports_one_priority_idx ON public.worker_work_reports (worker_id) WHERE status = 'in_progress' AND interrupts IS NOT NULL;

-- As before, except for the assigned task a pause was granted for.
CREATE OR REPLACE FUNCTION public.active_task_guard(p_user uuid, p_task uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('suc-active-task'), hashtext(p_user::text));
  IF EXISTS (SELECT 1 FROM public.person_task_lock(p_user) l
              WHERE (p_task IS NULL OR l.task_id IS DISTINCT FROM p_task)
                AND NOT (p_task IS NOT NULL AND l.kind = 'work'
                         AND EXISTS (SELECT 1 FROM public.work_task_holds h WHERE h.report_id = l.id AND h.priority_task_id = p_task))) THEN
    RAISE EXCEPTION 'suc:active_task' USING ERRCODE = 'P0001';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.active_task_guard(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.active_task_guard(uuid, uuid) TO service_role;

-- A new task: the only one, or the one a paused task makes room for.
CREATE OR REPLACE FUNCTION public.worker_work_reports_one_active()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('suc-active-task'), hashtext(NEW.worker_id::text));
  SELECT r.id INTO NEW.interrupts FROM public.worker_work_reports r
   WHERE r.worker_id = NEW.worker_id AND r.status = 'in_progress' AND r.interrupts IS NULL
     AND public.work_report_paused(r.id) AND NOT public.work_priority_open(r.id);
  IF NEW.interrupts IS NOT NULL THEN
    IF EXISTS (SELECT 1 FROM public.person_task_lock(NEW.worker_id) l WHERE l.id <> NEW.interrupts) THEN
      RAISE EXCEPTION 'suc:active_task' USING ERRCODE = 'P0001';
    END IF;
  -- A second own task is refused by worker_work_reports_one_active_idx, as before.
  ELSIF NOT EXISTS (SELECT 1 FROM public.worker_work_reports r WHERE r.worker_id = NEW.worker_id AND r.status = 'in_progress') THEN
    PERFORM public.active_task_guard(NEW.worker_id, NULL);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_one_active() FROM PUBLIC, anon, authenticated;

-- The pause now has its task; an open-ended one lasts until that task is finished.
CREATE OR REPLACE FUNCTION public.worker_work_reports_priority_started()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.work_task_holds SET priority_report_id = NEW.id, ends_at = CASE WHEN open_ended THEN NULL ELSE ends_at END
   WHERE report_id = NEW.interrupts AND status = 'granted' AND ended_at IS NULL AND ends_at > now();
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_priority_started() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER worker_work_reports_priority_started
  AFTER INSERT ON public.worker_work_reports
  FOR EACH ROW WHEN (NEW.status = 'in_progress' AND NEW.interrupts IS NOT NULL) EXECUTE FUNCTION public.worker_work_reports_priority_started();

-- As in 20261219180000, plus: description and notes may be corrected in progress; a paused task is locked.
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
  IF (NEW.id, NEW.worker_id, NEW.vehicle_id, NEW.interrupts, NEW.task_type, NEW.started_at, NEW.participant_ids, NEW.car_wash_participants,
      NEW.voice_path, NEW.voice_content_type, NEW.voice_size_bytes,
      NEW.photo_path, NEW.photo_content_type, NEW.photo_size_bytes, NEW.created_at)
     IS DISTINCT FROM
     (OLD.id, OLD.worker_id, OLD.vehicle_id, OLD.interrupts, OLD.task_type, OLD.started_at, OLD.participant_ids, OLD.car_wash_participants,
      OLD.voice_path, OLD.voice_content_type, OLD.voice_size_bytes,
      OLD.photo_path, OLD.photo_content_type, OLD.photo_size_bytes, OLD.created_at) THEN
    RAISE EXCEPTION 'a work report''s task details cannot change' USING ERRCODE = '23514';
  END IF;

  -- The description may be corrected only while the task is in progress.
  IF NEW.title IS DISTINCT FROM OLD.title AND NOT (OLD.status = 'in_progress' AND NEW.status = 'in_progress') THEN
    RAISE EXCEPTION 'a work report''s task details cannot change' USING ERRCODE = '23514';
  END IF;

  IF OLD.status = 'in_progress' THEN
    -- A paused task is locked: it is neither edited nor finished until it resumes.
    IF public.work_report_paused(OLD.id) THEN RAISE EXCEPTION 'suc:on_hold' USING ERRCODE = 'P0001'; END IF;
    IF NEW.status = 'pending' THEN
      v_min_before := coalesce(OLD.min_photos_before, public.worker_task_min_photos(OLD.task_type));
      v_min_after := coalesce(OLD.min_photos_after, public.worker_task_min_photos(OLD.task_type));
      SELECT count(*) FILTER (WHERE p.phase = 'before'), count(*) FILTER (WHERE p.phase = 'after')
        INTO v_before, v_after
        FROM public.worker_work_photos p WHERE p.report_id = OLD.id;
      IF v_before < v_min_before OR v_after < v_min_after THEN
        RAISE EXCEPTION 'task % needs at least % before and % after photos', OLD.id, v_min_before, v_min_after USING ERRCODE = '23514';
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

-- A task that is finished or cancelled drops its own requests, and the task it went before resumes.
CREATE OR REPLACE FUNCTION public.work_task_holds_close()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.work_task_holds SET status = 'cancelled' WHERE report_id = NEW.id AND status = 'requested';
  IF NEW.interrupts IS NOT NULL THEN
    UPDATE public.work_task_holds SET ended_at = now()
     WHERE report_id = NEW.interrupts AND priority_report_id = NEW.id AND status = 'granted' AND ended_at IS NULL AND (ends_at IS NULL OR ends_at > now());
    UPDATE public.work_task_holds SET status = 'cancelled' WHERE report_id = NEW.interrupts AND priority_report_id = NEW.id AND status = 'requested';
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.work_task_holds_close() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.assigned_tasks_resume_paused()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.work_task_holds SET ended_at = now()
   WHERE priority_task_id = NEW.id AND status = 'granted' AND ended_at IS NULL AND (ends_at IS NULL OR ends_at > now());
  UPDATE public.work_task_holds SET status = 'cancelled' WHERE priority_task_id = NEW.id AND status = 'requested';
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.assigned_tasks_resume_paused() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER assigned_tasks_resume_paused
  AFTER UPDATE ON public.assigned_tasks
  FOR EACH ROW WHEN (OLD.status <> 'completed' AND NEW.status = 'completed') EXECUTE FUNCTION public.assigned_tasks_resume_paused();

-- ── 3. Asking, deciding, resuming ───────────────────────────────────────────
-- The Worker pauses their task for one of higher priority. Returns 'granted' (the
-- first 15 minutes) or 'requested' (more than that, or open-ended). While the
-- higher-priority task is open this asks for more time for it.
DROP FUNCTION IF EXISTS public.work_hold_add(uuid, uuid, text);
CREATE OR REPLACE FUNCTION public.work_hold_add(p_report uuid, p_worker uuid, p_reason text, p_open_ended boolean DEFAULT false)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_report public.worker_work_reports%ROWTYPE;
  v_free boolean;
  v_open boolean;
  v_reason text := btrim(coalesce(p_reason, ''));
BEGIN
  IF char_length(v_reason) NOT BETWEEN 2 AND 500 THEN RAISE EXCEPTION 'suc:reason' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO v_report FROM public.worker_work_reports WHERE id = p_report AND worker_id = p_worker FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'suc:not_found' USING ERRCODE = 'P0001'; END IF;
  -- A higher-priority task is never paused itself.
  IF v_report.status <> 'in_progress' OR v_report.interrupts IS NOT NULL THEN RAISE EXCEPTION 'suc:not_active' USING ERRCODE = 'P0001'; END IF;
  v_open := public.work_priority_open(p_report);
  IF public.work_report_paused(p_report) AND NOT v_open THEN RAISE EXCEPTION 'suc:on_hold' USING ERRCODE = 'P0001'; END IF;
  IF EXISTS (SELECT 1 FROM public.work_task_holds WHERE report_id = p_report AND status = 'requested') THEN
    RAISE EXCEPTION 'suc:pending' USING ERRCODE = 'P0001';
  END IF;
  v_free := NOT coalesce(p_open_ended, false) AND NOT v_open
    AND NOT EXISTS (SELECT 1 FROM public.work_task_holds WHERE report_id = p_report AND worker_id = p_worker AND NOT needs_approval AND priority_task_id IS NULL);
  INSERT INTO public.work_task_holds (report_id, worker_id, reason, needs_approval, open_ended, status, started_at, ends_at, priority_report_id, priority_task_id)
  VALUES (p_report, p_worker, v_reason, NOT v_free, coalesce(p_open_ended, false), CASE WHEN v_free THEN 'granted' ELSE 'requested' END,
          CASE WHEN v_free THEN now() END, CASE WHEN v_free THEN now() + interval '15 minutes' END,
          (SELECT r.id FROM public.worker_work_reports r WHERE r.interrupts = p_report AND r.status = 'in_progress'),
          (SELECT a.id FROM public.work_task_holds h JOIN public.assigned_tasks a ON a.id = h.priority_task_id WHERE h.report_id = p_report AND a.status <> 'completed' LIMIT 1));
  RETURN CASE WHEN v_free THEN 'granted' ELSE 'requested' END;
END;
$$;
REVOKE ALL ON FUNCTION public.work_hold_add(uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.work_hold_add(uuid, uuid, text, boolean) TO service_role;

-- The Admin or Follow-up decides (permission checked by the app); the pause starts at approval.
CREATE OR REPLACE FUNCTION public.work_hold_decide(p_hold uuid, p_actor uuid, p_approve boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_report uuid;
  v_hold public.work_task_holds%ROWTYPE;
  v_linked boolean;
BEGIN
  -- The task first, then the pause: the same order as adding one and finishing the task.
  SELECT report_id INTO v_report FROM public.work_task_holds WHERE id = p_hold;
  IF NOT FOUND OR p_approve IS NULL THEN RAISE EXCEPTION 'suc:not_found' USING ERRCODE = 'P0001'; END IF;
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

-- The Worker resumes early, when no higher-priority task is open (finishing that one resumes by itself).
CREATE OR REPLACE FUNCTION public.work_hold_resume(p_report uuid, p_worker uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.worker_work_reports WHERE id = p_report AND worker_id = p_worker FOR UPDATE;
  IF public.work_report_paused(p_report) AND public.work_priority_open(p_report) THEN RAISE EXCEPTION 'suc:priority_open' USING ERRCODE = 'P0001'; END IF;
  UPDATE public.work_task_holds SET ended_at = now()
   WHERE report_id = p_report AND worker_id = p_worker AND status = 'granted' AND ended_at IS NULL AND ends_at > now();
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.work_hold_resume(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.work_hold_resume(uuid, uuid) TO service_role;

-- ── 4. Tasks the Admin assigns with a time ──────────────────────────────────
-- As in 20261220150000; the time cannot change either.
CREATE OR REPLACE FUNCTION public.assigned_tasks_guard_update()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF (NEW.id, NEW.branch_id, NEW.task_type, NEW.task_type_names, NEW.description, NEW.created_by, NEW.created_at, NEW.vehicle_id, NEW.maintenance_card_id, NEW.due_at, NEW.multi_day_maintenance, NEW.duration_minutes)
     IS DISTINCT FROM
     (OLD.id, OLD.branch_id, OLD.task_type, OLD.task_type_names, OLD.description, OLD.created_by, OLD.created_at, OLD.vehicle_id, OLD.maintenance_card_id, OLD.due_at, OLD.multi_day_maintenance, OLD.duration_minutes) THEN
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
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.assigned_tasks_guard_update() FROM PUBLIC, anon, authenticated;

-- As in 20261220150000; accepting a task with a time pauses the person's own task.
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
  IF v_task.awaits_shift THEN RETURN 'waiting'; END IF;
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

COMMIT;

-- Rollback (only while no Worker has two tasks in progress; open-ended pauses are lost):
--   BEGIN;
--   DROP TRIGGER assigned_tasks_resume_paused ON public.assigned_tasks; DROP FUNCTION public.assigned_tasks_resume_paused();
--   DROP TRIGGER worker_work_reports_priority_started ON public.worker_work_reports; DROP FUNCTION public.worker_work_reports_priority_started();
--   DROP FUNCTION public.work_hold_add(uuid, uuid, text, boolean);
--   re-create active_task_guard, worker_work_reports_one_active, work_task_holds_close, work_hold_add, work_hold_decide, work_hold_resume,
--     assigned_tasks_guard_update and assigned_task_accept from 20261220150000, and worker_work_reports_guard_update from 20261219180000;
--   DROP FUNCTION public.work_report_paused(uuid), public.work_priority_open(uuid);
--   DROP INDEX public.worker_work_reports_one_priority_idx, public.worker_work_reports_one_active_idx;
--   CREATE UNIQUE INDEX worker_work_reports_one_active_idx ON public.worker_work_reports (worker_id) WHERE status = 'in_progress';
--   DELETE FROM public.work_task_holds WHERE open_ended OR planned_minutes <> 15 OR priority_task_id IS NOT NULL;
--   DROP INDEX public.work_task_holds_one_free; CREATE UNIQUE INDEX work_task_holds_one_free ON public.work_task_holds (report_id, worker_id) WHERE NOT needs_approval;
--   ALTER TABLE public.work_task_holds DROP CONSTRAINT work_task_holds_granted, DROP CONSTRAINT work_task_holds_length, DROP CONSTRAINT work_task_holds_ended,
--     DROP COLUMN open_ended, DROP COLUMN planned_minutes, DROP COLUMN priority_report_id, DROP COLUMN priority_task_id; re-create the three constraints from 20261220150000;
--   ALTER TABLE public.worker_work_reports DROP COLUMN interrupts;
--   ALTER TABLE public.assigned_tasks DROP COLUMN duration_minutes;
--   COMMIT;
