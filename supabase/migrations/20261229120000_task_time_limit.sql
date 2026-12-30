-- A task never stays open longer than three times its time (user request 2026-12-29).
--
-- A task of 30 minutes closes by itself after 90 minutes of work, unless something held it up:
--   * a pause (15 minutes, open-ended, or for a task the Admin assigned) is not counted, nor is the time its request
--     waited before it was approved, nor the time until the higher-priority task it made room for is done;
--   * a task on pause, or with a pause request still waiting for a decision, is not closed.
-- Only tasks with a time: a Worker's own task (allotted_minutes, from its type) and a task the Admin assigned with
-- minutes (duration_minutes), except maintenance of more than one day. Trips keep their own limit of 5 hours.
--
-- What a closed task becomes (chosen so that no work is lost and no delay disappears):
--   * a Worker's own task goes to Follow-up's review as it is, with the photos and notes it has ('pending'; 'recorded'
--     for a type that is not evaluated). Its duration is three times its time: over time, as any late task. The photo
--     minimums, readings and inspection asked at the end do not hold it back.
--   * an assigned task becomes 'completed' by the person who started it, and counts as a problem in the branch rate; it
--     is not counted as finished work in the Drivers' evaluation.
-- Both carry close_reason = 'auto' (as trips do), dated at the moment the time ran out.
--
-- Work done without a connection that arrives afterwards is not refused: work_report_reopen_late() takes the task up
-- again (15 minutes, close_after) so that its photos, notes and finish are stored; assigned_task_finish_late() records
-- when it really ended. A task Follow-up already reviewed stays as it is.
--
-- Contents:
--   1. worker_work_reports.close_reason, close_after; assigned_tasks.close_reason
--   2. guards: worker_work_reports_guard_update, worker_work_reports_readings_guard, assigned_tasks_guard_update
--      (each as before, plus the above)
--   3. task_worked(), task_time_monitor_run(), and its pg_cron job, every minute
--   4. work_report_reopen_late(), assigned_task_finish_late()
--   5. evaluation_driver_buckets, branch_operation_results (as before, plus close_reason)
--
-- Access model unchanged: RLS forced, no policies, service_role only.
-- EFFECT ON EXISTING DATA: open tasks already past three times their time are closed by the first run, dated at the
-- moment it ran out. Finished tasks do not change. Works with the app version before this one, which shows a closed
-- task as any finished one. Apply BEFORE deploying the app version that reads close_reason. Safe to re-run.
-- Rollback: end of file.

BEGIN;

-- ── 1. How a task was closed ────────────────────────────────────────────────
ALTER TABLE public.worker_work_reports
  ADD COLUMN IF NOT EXISTS close_reason text,
  -- Not closed by itself before this moment: work that arrived late is being stored.
  ADD COLUMN IF NOT EXISTS close_after  timestamptz;
ALTER TABLE public.worker_work_reports DROP CONSTRAINT IF EXISTS worker_work_reports_close_reason;
ALTER TABLE public.worker_work_reports ADD CONSTRAINT worker_work_reports_close_reason
  CHECK (close_reason IS NULL OR (close_reason = 'auto' AND completed_at IS NOT NULL));
ALTER TABLE public.assigned_tasks ADD COLUMN IF NOT EXISTS close_reason text;
ALTER TABLE public.assigned_tasks DROP CONSTRAINT IF EXISTS assigned_tasks_close_reason;
ALTER TABLE public.assigned_tasks ADD CONSTRAINT assigned_tasks_close_reason
  CHECK (close_reason IS NULL OR (close_reason = 'auto' AND status = 'completed'));

-- As in 20261209100000, except for a task that closed by itself.
ALTER TABLE public.worker_work_reports DROP CONSTRAINT IF EXISTS worker_work_reports_handover_inspection;
ALTER TABLE public.worker_work_reports ADD CONSTRAINT worker_work_reports_handover_inspection CHECK (
  task_type IS NULL OR task_type NOT IN ('vehicle_pickup', 'vehicle_delivery')
  OR status IN ('in_progress', 'cancelled')
  OR close_reason IS NOT NULL
  OR (odometer_km IS NOT NULL AND fuel_level IS NOT NULL AND condition_check IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS worker_work_reports_open_started_idx ON public.worker_work_reports (started_at) WHERE status = 'in_progress';

-- ── 2. Guards ───────────────────────────────────────────────────────────────
-- As in 20261223110000, plus: how a task was closed.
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
  -- An Admin's appeal decision (appeal_decide, this migration) changes the evaluation of a final task itself,
  -- inside its own transaction; nothing else may pass here.
  IF current_setting('suc.appeal_report', true) = OLD.id::text THEN
    RETURN NEW;
  END IF;
  -- Closed because its time ran out, or taken up again for work that arrived late (this migration's own functions).
  IF current_setting('suc.task_auto', true) = OLD.id::text THEN
    RETURN NEW;
  END IF;
  IF NEW.close_after IS DISTINCT FROM OLD.close_after
     OR (NEW.close_reason IS DISTINCT FROM OLD.close_reason AND NOT (OLD.status = 'in_progress' AND NEW.status IN ('pending', 'recorded'))) THEN
    RAISE EXCEPTION 'how a task was closed cannot change' USING ERRCODE = '23514';
  END IF;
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

-- As in 20261227190000, plus: a task closed by itself has no readings after the work.
CREATE OR REPLACE FUNCTION public.worker_work_reports_readings_guard()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_side text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT t.readings INTO NEW.required_readings FROM public.worker_task_types t WHERE t.key = NEW.task_type;
    IF NEW.readings ? 'after' THEN
      RAISE EXCEPTION 'suc:readings_after_at_start' USING ERRCODE = '23514';
    END IF;
    v_side := 'before';
  ELSE
    NEW.required_readings := OLD.required_readings;
    -- Closed because its time ran out: nobody was there to give the readings after the work.
    IF current_setting('suc.task_auto', true) = OLD.id::text THEN
      NEW.readings := OLD.readings;
      RETURN NEW;
    END IF;
    IF OLD.status = 'in_progress' AND NEW.status IN ('pending', 'recorded') THEN
      IF NEW.readings -> 'before' IS DISTINCT FROM OLD.readings -> 'before' THEN
        RAISE EXCEPTION 'suc:readings_final' USING ERRCODE = '23514';
      END IF;
      IF (NEW.readings #>> '{after,odometer}')::numeric < (NEW.readings #>> '{before,odometer}')::numeric THEN
        RAISE EXCEPTION 'suc:odometer_lower' USING ERRCODE = '23514';
      END IF;
      v_side := 'after';
    ELSIF NEW.readings IS DISTINCT FROM OLD.readings THEN
      RAISE EXCEPTION 'suc:readings_final' USING ERRCODE = '23514';
    ELSE
      RETURN NEW;
    END IF;
  END IF;

  IF public.worker_task_readings_missing(NEW.required_readings, v_side, NEW.readings -> v_side) THEN
    RAISE EXCEPTION 'suc:readings_required' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_readings_guard() FROM PUBLIC, anon, authenticated;

-- As in 20261223170000, plus: how a task was closed.
CREATE OR REPLACE FUNCTION public.assigned_tasks_guard_update()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF (NEW.id, NEW.branch_id, NEW.task_type, NEW.task_type_names, NEW.description, NEW.created_by, NEW.created_at, NEW.vehicle_id, NEW.maintenance_card_id, NEW.due_at, NEW.multi_day_maintenance, NEW.duration_minutes, NEW.scheduled_at, NEW.location_lat, NEW.location_lng)
     IS DISTINCT FROM
     (OLD.id, OLD.branch_id, OLD.task_type, OLD.task_type_names, OLD.description, OLD.created_by, OLD.created_at, OLD.vehicle_id, OLD.maintenance_card_id, OLD.due_at, OLD.multi_day_maintenance, OLD.duration_minutes, OLD.scheduled_at, OLD.location_lat, OLD.location_lng) THEN
    RAISE EXCEPTION 'an assigned task''s details cannot change' USING ERRCODE = 'check_violation';
  END IF;
  -- Closed because its time ran out, or its real end arrived late (this migration's own functions).
  IF current_setting('suc.task_auto', true) = OLD.id::text THEN
    RETURN NEW;
  END IF;
  IF NEW.close_reason IS DISTINCT FROM OLD.close_reason THEN
    RAISE EXCEPTION 'how a task was closed cannot change' USING ERRCODE = 'check_violation';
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

-- ── 3. Closing ──────────────────────────────────────────────────────────────
-- Time worked on a task since it started: without its approved pauses (from the moment they were asked for) and
-- without the time until the higher-priority task each made room for was done. Overlaps count once.
CREATE OR REPLACE FUNCTION public.task_worked(p_report uuid, p_task uuid, p_started timestamptz)
RETURNS interval
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT (now() - p_started) - coalesce((
    SELECT sum(upper(x) - lower(x)) FROM unnest((
      SELECT range_agg(tstzrange(p.f, p.t)) FROM (
        SELECT greatest(h.requested_at, p_started) AS f,
               least(now(), greatest(
                 coalesce(h.ended_at, h.ends_at, 'infinity'),
                 CASE WHEN r.status = 'in_progress' THEN 'infinity' ELSE r.completed_at END,
                 CASE WHEN a.id IS NULL THEN NULL WHEN a.status <> 'completed' THEN 'infinity' ELSE a.completed_at END)) AS t
        FROM public.work_task_holds h
        LEFT JOIN public.worker_work_reports r ON r.id = h.priority_report_id
        LEFT JOIN public.assigned_tasks a ON a.id = h.priority_task_id
        WHERE h.status = 'granted' AND (h.report_id = p_report OR h.assigned_task_id = p_task)
      ) p WHERE p.t > p.f
    )) AS x
  ), interval '0');
$$;
REVOKE ALL ON FUNCTION public.task_worked(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.task_worked(uuid, uuid, timestamptz) TO service_role;

-- Every minute: closes the tasks worked on for three times their time. Returns how many.
-- One task that cannot be closed never keeps the others open.
CREATE OR REPLACE FUNCTION public.task_time_monitor_run()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_row record;
  v_over interval;
  v_closed integer := 0;
BEGIN
  FOR v_row IN
    SELECT r.id, r.started_at, r.allotted_minutes * 3 AS minutes,
           EXISTS (SELECT 1 FROM public.worker_task_types t WHERE t.key = r.task_type AND NOT t.evaluated) AS unevaluated
      FROM public.worker_work_reports r
     WHERE r.status = 'in_progress' AND r.allotted_minutes IS NOT NULL
       AND r.started_at <= now() - make_interval(mins => r.allotted_minutes * 3)
       AND (r.close_after IS NULL OR r.close_after <= now())
       AND NOT public.work_report_paused(r.id) AND NOT public.work_priority_open(r.id)
       AND NOT EXISTS (SELECT 1 FROM public.work_task_holds h WHERE h.report_id = r.id AND h.status = 'requested')
     ORDER BY r.started_at
       FOR UPDATE OF r SKIP LOCKED
  LOOP
    v_over := public.task_worked(v_row.id, NULL, v_row.started_at) - make_interval(mins => v_row.minutes);
    CONTINUE WHEN v_over < interval '0';
    BEGIN
      PERFORM set_config('suc.task_auto', v_row.id::text, true);
      UPDATE public.worker_work_reports
         SET status = CASE WHEN v_row.unevaluated THEN 'recorded' ELSE 'pending' END, close_reason = 'auto', close_after = NULL,
             completed_at = greatest(started_at, now() - v_over), duration_minutes = v_row.minutes
       WHERE id = v_row.id;
      v_closed := v_closed + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'task % was not closed: % %', v_row.id, SQLSTATE, SQLERRM;
    END;
  END LOOP;

  FOR v_row IN
    SELECT a.id, a.started_at, a.duration_minutes * 3 AS minutes
      FROM public.assigned_tasks a
     WHERE a.status = 'in_progress' AND a.duration_minutes IS NOT NULL AND NOT a.multi_day_maintenance
       AND a.started_at <= now() - make_interval(mins => a.duration_minutes * 3)
       AND NOT public.assigned_task_paused(a.id)
       AND NOT EXISTS (SELECT 1 FROM public.work_task_holds h WHERE h.assigned_task_id = a.id AND h.status = 'requested')
     ORDER BY a.started_at
       FOR UPDATE OF a SKIP LOCKED
  LOOP
    v_over := public.task_worked(NULL, v_row.id, v_row.started_at) - make_interval(mins => v_row.minutes);
    CONTINUE WHEN v_over < interval '0';
    BEGIN
      PERFORM set_config('suc.task_auto', v_row.id::text, true);
      UPDATE public.assigned_tasks
         SET status = 'completed', close_reason = 'auto', completed_at = greatest(started_at, now() - v_over), completed_by = started_by
       WHERE id = v_row.id;
      v_closed := v_closed + 1;
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'assigned task % was not closed: % %', v_row.id, SQLSTATE, SQLERRM;
    END;
  END LOOP;
  PERFORM set_config('suc.task_auto', '', true);
  RETURN v_closed;
END;
$$;
REVOKE ALL ON FUNCTION public.task_time_monitor_run() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.task_time_monitor_run() TO service_role;

-- ── 4. Work done without a connection that arrives after the task closed ────
-- Takes up the Worker's own task again so that the work recorded on the device is stored. False when it did not close
-- by itself, was reviewed since, or the Worker has another task in progress.
CREATE OR REPLACE FUNCTION public.work_report_reopen_late(p_report uuid, p_worker uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_done boolean;
BEGIN
  PERFORM set_config('suc.task_auto', p_report::text, true);
  BEGIN
    UPDATE public.worker_work_reports
       SET status = 'in_progress', close_reason = NULL, completed_at = NULL, duration_minutes = NULL, close_after = now() + interval '15 minutes'
     WHERE id = p_report AND worker_id = p_worker AND close_reason = 'auto' AND status IN ('pending', 'recorded');
    v_done := FOUND;
  EXCEPTION WHEN unique_violation THEN
    v_done := false;
  END;
  PERFORM set_config('suc.task_auto', '', true);
  RETURN v_done;
END;
$$;
REVOKE ALL ON FUNCTION public.work_report_reopen_late(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.work_report_reopen_late(uuid, uuid) TO service_role;

-- The person completed the task at p_at, before it closed by itself: that is when it ended. Completed after its time
-- ran out, it stays closed as it is. False when it did not close by itself, or is not theirs.
CREATE OR REPLACE FUNCTION public.assigned_task_finish_late(p_task uuid, p_actor uuid, p_at timestamptz)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_task public.assigned_tasks%ROWTYPE;
BEGIN
  SELECT * INTO v_task FROM public.assigned_tasks WHERE id = p_task FOR UPDATE;
  IF NOT FOUND OR p_at IS NULL OR v_task.close_reason IS DISTINCT FROM 'auto'
     OR p_actor NOT IN (v_task.assignee_id, coalesce(v_task.backup_id, v_task.assignee_id)) THEN
    RETURN false;
  END IF;
  IF p_at < v_task.completed_at THEN
    PERFORM set_config('suc.task_auto', p_task::text, true);
    UPDATE public.assigned_tasks SET close_reason = NULL, completed_at = greatest(started_at, p_at), completed_by = p_actor WHERE id = p_task;
    PERFORM set_config('suc.task_auto', '', true);
  END IF;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.assigned_task_finish_late(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.assigned_task_finish_late(uuid, uuid, timestamptz) TO service_role;

-- ── 5. Evaluations and the branch rate ──────────────────────────────────────
-- As in 20261220150000, without assigned tasks that closed by themselves (as trips closed for their traveler).
CREATE OR REPLACE FUNCTION public.evaluation_driver_buckets(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (driver_id uuid, day text, task_type text, on_time boolean, tasks integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT f.driver_id, to_char(f.finished_at AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD'), f.task_type, f.finished_at <= f.due, count(*)::integer
  FROM (
    SELECT a.completed_by AS driver_id, a.completed_at AS finished_at, a.task_type::text AS task_type, a.due_at AS due
    FROM public.assigned_tasks a WHERE a.status = 'completed' AND a.close_reason IS NULL AND a.completed_at >= p_from AND a.completed_at < p_to
    UNION ALL
    SELECT t.driver_id, t.ended_at, NULL, t.expected_arrival_at
    FROM public.trips t WHERE t.assigned_task_id IS NULL AND t.close_reason IS NULL AND t.ended_at >= p_from AND t.ended_at < p_to
  ) f
  JOIN auth.users u ON u.id = f.driver_id AND lower(u.raw_app_meta_data ->> 'role') = 'driver'
  GROUP BY 1, 2, 3, 4
  ORDER BY 1, 2, 3, 4;
$$;
REVOKE ALL ON FUNCTION public.evaluation_driver_buckets(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.evaluation_driver_buckets(timestamptz, timestamptz) TO service_role;

-- As in 20261228170000, plus: an assigned task that closed by itself had a problem.
CREATE OR REPLACE FUNCTION public.branch_operation_results(p_from timestamptz[], p_to timestamptz[])
RETURNS json
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH windows AS MATERIALIZED (
    SELECT (w.n - 1)::integer AS slot, w.f, w.t FROM unnest(p_from, p_to) WITH ORDINALITY AS w (f, t, n)
  ),
  bounds AS MATERIALIZED (SELECT min(f) AS lo, max(t) AS hi FROM windows),
  people AS MATERIALIZED (
    SELECT u.id, lower(u.raw_app_meta_data ->> 'role') AS role,
           CASE WHEN u.raw_app_meta_data ->> 'branch_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                THEN lower(u.raw_app_meta_data ->> 'branch_id')::uuid END AS branch_id
    FROM auth.users u
  ),
  card_delays AS (
    SELECT d.card_id, min(d.detected_at) AS issue_at FROM public.delays d
    WHERE d.kind = 'maintenance' AND d.resolution IS DISTINCT FROM 'extension'
    GROUP BY d.card_id
  ),
  road_incidents AS (
    SELECT d.trip_id, min(d.detected_at) AS issue_at FROM public.delays d WHERE d.kind = 'road' GROUP BY d.trip_id
  ),
  trips AS MATERIALIZED (
    SELECT t.assigned_task_id, coalesce(t.branch_id, p.branch_id, v.branch_id) AS branch_id,
           coalesce(t.traveler_role, p.role, 'driver') AS role, t.ended_at AS done_at,
           least(CASE WHEN t.expected_arrival_at < coalesce(t.ended_at, 'infinity') THEN t.expected_arrival_at END,
                 CASE WHEN t.close_reason IS NOT NULL THEN t.ended_at END, i.issue_at) AS issue_at
    FROM public.trips t
    CROSS JOIN bounds b
    LEFT JOIN people p ON p.id = t.driver_id
    LEFT JOIN public.vehicles v ON v.id = t.vehicle_id
    LEFT JOIN public.maintenance_cards c ON c.id = t.maintenance_card_id
    LEFT JOIN road_incidents i ON i.trip_id = t.id
    WHERE t.started_at IS NOT NULL AND (t.ended_at IS NULL OR t.ended_at >= b.lo) AND c.is_test IS NOT TRUE
  ),
  task_trips AS (
    SELECT t.assigned_task_id, min(t.issue_at) AS issue_at FROM trips t WHERE t.assigned_task_id IS NOT NULL GROUP BY t.assigned_task_id
  ),
  missed_offers AS (
    SELECT o.task_id, min(o.resolved_at) AS issue_at FROM public.assigned_task_offers o WHERE o.penalty_stars > 0 GROUP BY o.task_id
  ),
  holds AS (
    -- A hold still running (no end, or an end to come) makes held infinite: that task is not late now.
    SELECT h.report_id, sum(CASE WHEN coalesce(h.ended_at, h.ends_at, 'infinity') > b.hi THEN 1e9 ELSE extract(epoch FROM coalesce(h.ended_at, h.ends_at) - h.started_at) END) AS held
    FROM public.work_task_holds h CROSS JOIN bounds b
    WHERE h.status = 'granted' AND h.report_id IS NOT NULL
    GROUP BY h.report_id
  ),
  operations AS (
    SELECT c.branch_id, 'supervisor' AS role, c.closed_at AS done_at,
           least(CASE WHEN c.due_at < coalesce(c.closed_at, 'infinity') THEN c.due_at END, d.issue_at) AS issue_at
    FROM public.maintenance_cards c
    CROSS JOIN bounds b
    LEFT JOIN card_delays d ON d.card_id = c.id
    WHERE c.is_test = false AND (c.closed_at IS NULL OR c.closed_at >= b.lo)
    UNION ALL
    SELECT a.branch_id, coalesce(p.role, 'worker'), a.completed_at,
           least(CASE WHEN a.due_at < coalesce(a.completed_at, 'infinity') THEN a.due_at END,
                 CASE WHEN a.close_reason IS NOT NULL THEN a.completed_at END, o.issue_at, t.issue_at)
    FROM public.assigned_tasks a
    CROSS JOIN bounds b
    LEFT JOIN people p ON p.id = coalesce(a.completed_by, a.started_by, a.assignee_id)
    LEFT JOIN public.maintenance_cards c ON c.id = a.maintenance_card_id
    LEFT JOIN missed_offers o ON o.task_id = a.id
    LEFT JOIN task_trips t ON t.assigned_task_id = a.id
    WHERE (a.completed_at IS NULL OR a.completed_at >= b.lo) AND c.is_test IS NOT TRUE
    UNION ALL
    SELECT p.branch_id, coalesce(p.role, 'worker'), CASE WHEN r.status <> 'in_progress' THEN r.completed_at END,
           CASE WHEN r.status = 'in_progress' THEN r.started_at + make_interval(secs => (r.allotted_minutes * 60 + coalesce(h.held, 0))::double precision)
                WHEN r.status = 'rejected' OR r.duration_minutes > r.allotted_minutes THEN r.completed_at END
    FROM public.worker_work_reports r
    CROSS JOIN bounds b
    JOIN people p ON p.id = r.worker_id
    LEFT JOIN holds h ON h.report_id = r.id AND r.status = 'in_progress'
    WHERE r.status <> 'cancelled' AND (r.status = 'in_progress' OR r.completed_at >= b.lo)
    UNION ALL
    SELECT t.branch_id, t.role, t.done_at, t.issue_at FROM trips t WHERE t.assigned_task_id IS NULL
  ),
  counted AS (
    SELECT o.branch_id, o.role, w.slot,
           (count(*) FILTER (WHERE o.done_at <= w.t AND (o.issue_at IS NULL OR o.issue_at > o.done_at)))::integer AS clean,
           (count(*) FILTER (WHERE o.done_at <= w.t AND o.issue_at <= o.done_at))::integer AS issues,
           (count(*) FILTER (WHERE o.done_at IS NULL OR o.done_at > w.t))::integer AS late
    FROM operations o
    JOIN windows w ON (o.done_at >= w.f AND o.done_at <= w.t) OR ((o.done_at IS NULL OR o.done_at > w.t) AND o.issue_at <= w.t)
    WHERE o.branch_id IS NOT NULL
    GROUP BY o.branch_id, o.role, w.slot
  )
  SELECT coalesce(json_agg(json_build_array(branch_id, role, slot, clean, issues, late) ORDER BY branch_id, role, slot), '[]'::json) FROM counted;
$$;
REVOKE ALL ON FUNCTION public.branch_operation_results(timestamptz[], timestamptz[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.branch_operation_results(timestamptz[], timestamptz[]) TO service_role;

SELECT cron.schedule('suc-task-time', '* * * * *', 'SELECT public.task_time_monitor_run();');

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261229120000', 'task_time_limit') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (tasks already closed stay closed; that they closed by themselves is no longer shown):
--   BEGIN;
--   SELECT cron.unschedule('suc-task-time');
--   DROP FUNCTION public.task_time_monitor_run(), public.task_worked(uuid, uuid, timestamptz),
--     public.work_report_reopen_late(uuid, uuid), public.assigned_task_finish_late(uuid, uuid, timestamptz);
--   re-create worker_work_reports_guard_update from 20261223110000, worker_work_reports_readings_guard from 20261227190000,
--     assigned_tasks_guard_update from 20261223170000, evaluation_driver_buckets from 20261220150000 and
--     branch_operation_results from 20261228170000;
--   DROP INDEX public.worker_work_reports_open_started_idx;
--   ALTER TABLE public.worker_work_reports DROP CONSTRAINT worker_work_reports_close_reason, DROP COLUMN close_after;
--   (worker_work_reports.close_reason stays while handover tasks closed by themselves have no inspection)
--   ALTER TABLE public.assigned_tasks DROP CONSTRAINT assigned_tasks_close_reason, DROP COLUMN close_reason;
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261229120000';
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;
