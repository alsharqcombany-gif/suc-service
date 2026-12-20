-- Task holds, shifts, availability and task acceptance, active-task lock, trip
-- closure, personal notes, Driver evaluations.
--
-- Requested by the user on 2026-12-20 (with the adjustments of the same day):
--   1. Hold: a Worker pauses their task in progress for 15 minutes, always with a
--      written reason. The first hold of a task needs nobody; every further one
--      needs the approval of the Admin or the Follow-up Department.
--   2. Two automatic statuses: Available / Busy (an active task or trip) and
--      Working / Not working (the shift schedule the Admin assigns, Asia/Riyadh).
--      A task the Admin assigns to a Worker or Driver must be accepted within
--      10 minutes. The 10 minutes start when the person is Working: for somebody
--      off shift the task waits and is offered when their next shift begins. Not
--      accepted in time, it moves to the designated (backup) person, then to
--      other Available and Working people, until somebody accepts. The first
--      person loses one star if they were Available and Working when asked.
--   3. Active-task lock: a Worker or Driver with an active task cannot start
--      another task or trip. Exception: a maintenance task the Admin marked as
--      lasting more than one day.
--   4. Trips: Follow-up may close a trip open for more than 3 hours; a trip open
--      for 5 hours is closed automatically.
--   5. Notes: a person's own notes.
--   6. Drivers are evaluated too, so the star is taken off their rating as well.
--
-- Contents:
--   1. person_shifts, person_working(), person_next_shift()
--   2. assigned_tasks.accept_by / accepted_at / accepted_by / awaits_shift /
--      multi_day_maintenance; person_active_tasks(), person_task_lock(),
--      active_task_guard(), person_busy(), people_availability()
--   3. assigned_task_offers (history of who was asked), assigned_task_accept(),
--      task_offer_monitor_run()
--   4. work_task_holds, work_hold_add(), work_hold_decide(), work_hold_resume()
--   5. trips.close_reason / closed_by, trip_monitor_run()
--   6. personal_notes
--   7. branch_evaluations scope 'drivers', evaluation_driver_buckets()
--   8. two pg_cron jobs, every minute
--
-- accept_by NULL and awaits_shift false = no acceptance needed: existing tasks,
-- tasks of Maintenance Supervisors, and transport tasks a Supervisor assigns.
--
-- Access model unchanged: RLS forced, no policies, service_role only; the app
-- authorizes every call. Apply BEFORE deploying the app version that uses it.
-- EFFECT ON EXISTING DATA: no row is deleted and no existing column is changed
-- or dropped. The only rows updated are trips open for 5 hours or more: the
-- first trip_monitor_run() ends them at their 5-hour mark.
-- Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Shift schedules ──────────────────────────────────────────────────────
-- One schedule per Worker or Driver, assigned by the Admin: the days a shift
-- starts on (0 = Sunday … 6 = Saturday) and its hours in Asia/Riyadh, with an
-- optional second period for split shifts. An end before its start is the next
-- day. Nobody without a row is Working.
CREATE TABLE IF NOT EXISTS public.person_shifts (
  user_id           uuid        PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  work_days         smallint[]  NOT NULL,
  starts_at         time        NOT NULL,
  ends_at           time        NOT NULL,
  second_starts_at  time,
  second_ends_at    time,
  updated_by        uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT person_shifts_days CHECK (cardinality(work_days) BETWEEN 1 AND 7 AND array_position(work_days, NULL) IS NULL AND work_days <@ ARRAY[0,1,2,3,4,5,6]::smallint[]),
  CONSTRAINT person_shifts_hours CHECK (starts_at <> ends_at AND (second_starts_at IS NULL) = (second_ends_at IS NULL) AND (second_starts_at IS NULL OR second_starts_at <> second_ends_at))
);
ALTER TABLE public.person_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.person_shifts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.person_shifts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.person_shifts TO service_role;

-- Whether the person's shift is under way.
CREATE OR REPLACE FUNCTION public.person_working(p_user uuid, p_now timestamptz DEFAULT now())
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.person_shifts s
    CROSS JOIN LATERAL (SELECT p_now AT TIME ZONE 'Asia/Riyadh' AS local) n
    CROSS JOIN LATERAL (VALUES (s.starts_at, s.ends_at), (s.second_starts_at, s.second_ends_at)) AS v (starts, ends)
    CROSS JOIN LATERAL (SELECT extract(dow FROM n.local)::smallint AS today, n.local::time AS clock) d
    WHERE s.user_id = p_user AND v.starts IS NOT NULL
      AND CASE WHEN v.starts < v.ends THEN d.today = ANY (s.work_days) AND d.clock >= v.starts AND d.clock < v.ends
               ELSE (d.today = ANY (s.work_days) AND d.clock >= v.starts)
                 OR (((d.today + 6) % 7)::smallint = ANY (s.work_days) AND d.clock < v.ends) END);
$$;
REVOKE ALL ON FUNCTION public.person_working(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.person_working(uuid, timestamptz) TO service_role;

-- When the person's next shift begins; NULL without a schedule.
CREATE OR REPLACE FUNCTION public.person_next_shift(p_user uuid, p_now timestamptz DEFAULT now())
RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT min(c.at)
  FROM public.person_shifts s
  CROSS JOIN LATERAL (VALUES (s.starts_at), (s.second_starts_at)) AS v (starts)
  CROSS JOIN generate_series(0, 7) AS g (ahead)
  CROSS JOIN LATERAL (SELECT (p_now AT TIME ZONE 'Asia/Riyadh')::date + g.ahead AS day) d
  CROSS JOIN LATERAL (SELECT (d.day + v.starts) AT TIME ZONE 'Asia/Riyadh' AS at) c
  WHERE s.user_id = p_user AND v.starts IS NOT NULL AND extract(dow FROM d.day)::smallint = ANY (s.work_days) AND c.at > p_now;
$$;
REVOKE ALL ON FUNCTION public.person_next_shift(uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.person_next_shift(uuid, timestamptz) TO service_role;

-- ── 2. Assigned tasks: acceptance, active tasks and the lock ────────────────
ALTER TABLE public.assigned_tasks
  ADD COLUMN IF NOT EXISTS accept_by   timestamptz,
  ADD COLUMN IF NOT EXISTS accepted_at timestamptz,
  ADD COLUMN IF NOT EXISTS accepted_by uuid REFERENCES auth.users (id) ON DELETE RESTRICT,
  -- Assigned while the person was off shift: offered when their next shift begins.
  ADD COLUMN IF NOT EXISTS awaits_shift boolean NOT NULL DEFAULT false,
  -- Set by the Admin: a maintenance task of more than one day, which does not lock the person's access.
  ADD COLUMN IF NOT EXISTS multi_day_maintenance boolean NOT NULL DEFAULT false;
ALTER TABLE public.assigned_tasks DROP CONSTRAINT IF EXISTS assigned_tasks_acceptance_shape;
ALTER TABLE public.assigned_tasks ADD CONSTRAINT assigned_tasks_acceptance_shape
  CHECK ((accepted_at IS NULL) = (accepted_by IS NULL) AND (accepted_at IS NULL OR accept_by IS NOT NULL)
    AND (NOT awaits_shift OR (status = 'new' AND accept_by IS NULL)));
CREATE INDEX IF NOT EXISTS assigned_tasks_unaccepted_idx ON public.assigned_tasks (accept_by)
  WHERE accept_by IS NOT NULL AND accepted_at IS NULL AND status = 'new';
CREATE INDEX IF NOT EXISTS assigned_tasks_awaiting_shift_idx ON public.assigned_tasks (created_at) WHERE awaits_shift;
CREATE INDEX IF NOT EXISTS assigned_tasks_started_by_idx ON public.assigned_tasks (started_by) WHERE status = 'in_progress';

CREATE TABLE IF NOT EXISTS public.assigned_task_offers (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id        uuid        NOT NULL REFERENCES public.assigned_tasks (id) ON DELETE CASCADE,
  user_id        uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  position       integer     NOT NULL CHECK (position >= 1),
  offered_at     timestamptz NOT NULL,
  expires_at     timestamptz NOT NULL,
  -- Available and Working when the task was offered.
  was_available  boolean     NOT NULL,
  status         text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'expired', 'withdrawn')),
  resolved_at    timestamptz,
  -- Stars taken off the person's rating for not accepting in time.
  penalty_stars  smallint    NOT NULL DEFAULT 0 CHECK (penalty_stars BETWEEN 0 AND 1),
  CONSTRAINT assigned_task_offers_position UNIQUE (task_id, position),
  CONSTRAINT assigned_task_offers_resolved CHECK ((status = 'pending') = (resolved_at IS NULL)),
  CONSTRAINT assigned_task_offers_penalty CHECK (penalty_stars = 0 OR (status = 'expired' AND position = 1 AND was_available))
);
CREATE UNIQUE INDEX IF NOT EXISTS assigned_task_offers_one_pending ON public.assigned_task_offers (task_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS assigned_task_offers_user_idx ON public.assigned_task_offers (user_id, offered_at DESC);
CREATE INDEX IF NOT EXISTS assigned_task_offers_penalty_idx ON public.assigned_task_offers (resolved_at) WHERE penalty_stars > 0;
ALTER TABLE public.assigned_task_offers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.assigned_task_offers FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.assigned_task_offers FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.assigned_task_offers TO service_role;

-- What the person has under way: their own task in progress, an assigned task
-- they accepted or started, an open trip. `locks` is false for a maintenance
-- task of more than one day and for its trips.
CREATE OR REPLACE FUNCTION public.person_active_tasks(p_user uuid)
RETURNS TABLE (kind text, id uuid, task_id uuid, locks boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT 'work', r.id, NULL::uuid, true FROM public.worker_work_reports r WHERE r.status = 'in_progress' AND r.worker_id = p_user
  UNION ALL
  SELECT 'assigned', a.id, a.id, NOT a.multi_day_maintenance FROM public.assigned_tasks a
   WHERE (a.status = 'in_progress' AND a.started_by = p_user) OR (a.status = 'new' AND a.assignee_id = p_user AND a.accepted_by = p_user)
  UNION ALL
  SELECT 'trip', t.id, t.assigned_task_id, NOT coalesce(a.multi_day_maintenance, false)
    FROM public.trips t LEFT JOIN public.assigned_tasks a ON a.id = t.assigned_task_id
   WHERE t.driver_id = p_user AND t.ended_at IS NULL;
$$;
REVOKE ALL ON FUNCTION public.person_active_tasks(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.person_active_tasks(uuid) TO service_role;

-- The active tasks that limit a Worker or Driver to their task; none for every other role.
CREATE OR REPLACE FUNCTION public.person_task_lock(p_user uuid)
RETURNS TABLE (kind text, id uuid, task_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT a.kind, a.id, a.task_id FROM public.person_active_tasks(p_user) a
  WHERE a.locks AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_user AND lower(u.raw_app_meta_data ->> 'role') IN ('worker', 'driver'));
$$;
REVOKE ALL ON FUNCTION public.person_task_lock(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.person_task_lock(uuid) TO service_role;

-- Refuses a new task or trip while another one is active (`p_task`: the assigned
-- task being accepted, started or driven for). One person's starts run one at a time.
CREATE OR REPLACE FUNCTION public.active_task_guard(p_user uuid, p_task uuid)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('suc-active-task'), hashtext(p_user::text));
  IF EXISTS (SELECT 1 FROM public.person_task_lock(p_user) l WHERE p_task IS NULL OR l.task_id IS DISTINCT FROM p_task) THEN
    RAISE EXCEPTION 'suc:active_task' USING ERRCODE = 'P0001';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.active_task_guard(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.active_task_guard(uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.worker_work_reports_one_active()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  -- A second own task is refused by worker_work_reports_one_active_idx, as before.
  IF NOT EXISTS (SELECT 1 FROM public.worker_work_reports r WHERE r.worker_id = NEW.worker_id AND r.status = 'in_progress') THEN
    PERFORM public.active_task_guard(NEW.worker_id, NULL);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_one_active() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER worker_work_reports_one_active
  BEFORE INSERT ON public.worker_work_reports
  FOR EACH ROW WHEN (NEW.status = 'in_progress') EXECUTE FUNCTION public.worker_work_reports_one_active();

CREATE OR REPLACE FUNCTION public.trips_one_active()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  -- A second open trip is refused by trips_one_open_per_driver, as before.
  IF NOT EXISTS (SELECT 1 FROM public.trips t WHERE t.driver_id = NEW.driver_id AND t.ended_at IS NULL) THEN
    PERFORM public.active_task_guard(NEW.driver_id, NEW.assigned_task_id);
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.trips_one_active() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER trips_one_active
  BEFORE INSERT ON public.trips
  FOR EACH ROW WHEN (NEW.ended_at IS NULL AND NEW.driver_id IS NOT NULL) EXECUTE FUNCTION public.trips_one_active();

-- Busy: something active (also as a participant in somebody's task), or a task
-- they are being asked to accept right now (`p_except`: a task left out).
CREATE OR REPLACE FUNCTION public.person_busy(p_user uuid, p_except uuid DEFAULT NULL, p_now timestamptz DEFAULT now())
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (SELECT 1 FROM public.person_active_tasks(p_user) t WHERE p_except IS NULL OR t.task_id IS DISTINCT FROM p_except)
      OR EXISTS (SELECT 1 FROM public.worker_work_reports r WHERE r.status = 'in_progress' AND p_user = ANY (r.participant_ids))
      OR EXISTS (SELECT 1 FROM public.assigned_tasks a
                  WHERE a.id IS DISTINCT FROM p_except AND a.status = 'new' AND a.assignee_id = p_user AND a.accepted_at IS NULL AND a.accept_by > p_now);
$$;
REVOKE ALL ON FUNCTION public.person_busy(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.person_busy(uuid, uuid, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.people_availability(p_users uuid[])
RETURNS TABLE (user_id uuid, available boolean, working boolean, scheduled boolean, next_shift_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT u.id, NOT public.person_busy(u.id), public.person_working(u.id),
         EXISTS (SELECT 1 FROM public.person_shifts s WHERE s.user_id = u.id), public.person_next_shift(u.id)
  FROM (SELECT DISTINCT unnest(p_users) AS id) u;
$$;
REVOKE ALL ON FUNCTION public.people_availability(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.people_availability(uuid[]) TO service_role;

-- ── 3. Offers ───────────────────────────────────────────────────────────────
-- On insert: as before; a task that needs acceptance gets its deadline from the
-- database clock, or waits for the person's shift when they are not Working.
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
  NEW.awaits_shift := NEW.accept_by IS NOT NULL AND NOT public.person_working(NEW.assignee_id);
  IF NEW.accept_by IS NOT NULL THEN
    NEW.accept_by := CASE WHEN NEW.awaits_shift THEN NULL ELSE now() + interval '10 minutes' END;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.assigned_tasks_guard_insert() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.assigned_tasks_first_offer()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.assigned_task_offers (task_id, user_id, position, offered_at, expires_at, was_available)
  VALUES (NEW.id, NEW.assignee_id, 1, now(), NEW.accept_by,
          public.person_working(NEW.assignee_id) AND NOT public.person_busy(NEW.assignee_id, NEW.id));
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.assigned_tasks_first_offer() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER assigned_tasks_first_offer
  AFTER INSERT ON public.assigned_tasks
  FOR EACH ROW WHEN (NEW.accept_by IS NOT NULL) EXECUTE FUNCTION public.assigned_tasks_first_offer();

-- On update: as in 20261212160000. New: acceptance and reassignment of a task
-- nobody started yet, only through the functions below (transaction flag); and
-- the responsible person must accept before starting.
CREATE OR REPLACE FUNCTION public.assigned_tasks_guard_update()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF (NEW.id, NEW.branch_id, NEW.task_type, NEW.task_type_names, NEW.description, NEW.created_by, NEW.created_at, NEW.vehicle_id, NEW.maintenance_card_id, NEW.due_at, NEW.multi_day_maintenance)
     IS DISTINCT FROM
     (OLD.id, OLD.branch_id, OLD.task_type, OLD.task_type_names, OLD.description, OLD.created_by, OLD.created_at, OLD.vehicle_id, OLD.maintenance_card_id, OLD.due_at, OLD.multi_day_maintenance) THEN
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

-- A task the backup person started: nobody is being asked any more.
CREATE OR REPLACE FUNCTION public.assigned_tasks_withdraw_offer()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.assigned_task_offers SET status = 'withdrawn', resolved_at = now() WHERE task_id = NEW.id AND status = 'pending';
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.assigned_tasks_withdraw_offer() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER assigned_tasks_withdraw_offer
  AFTER UPDATE ON public.assigned_tasks
  FOR EACH ROW WHEN (OLD.status = 'new' AND NEW.status = 'in_progress') EXECUTE FUNCTION public.assigned_tasks_withdraw_offer();

-- Who is asked next for a task; NULL when nobody is eligible now.
--   1. The designated (backup) person, if not asked yet. Supervisors have no
--      shift schedule, so a designated Supervisor is always eligible.
--   2. Same role as the first person and same branch, Available and Working:
--      those not asked yet first, then whoever was asked longest ago.
CREATE OR REPLACE FUNCTION public.assigned_task_next_person(p_task uuid, p_now timestamptz)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH task AS (SELECT * FROM public.assigned_tasks WHERE id = p_task),
  first_role AS (
    SELECT lower(u.raw_app_meta_data ->> 'role') AS role
    FROM public.assigned_task_offers o JOIN auth.users u ON u.id = o.user_id
    WHERE o.task_id = p_task AND o.position = 1
  ),
  people AS (
    SELECT u.id, u.id = task.backup_id AS designated,
           lower(u.raw_app_meta_data ->> 'role') AS role,
           u.raw_app_meta_data ->> 'branch_id' = task.branch_id::text AS same_branch,
           public.person_working(u.id, p_now) AS working,
           (SELECT max(o.offered_at) FROM public.assigned_task_offers o WHERE o.task_id = p_task AND o.user_id = u.id) AS asked_at
    FROM task
    JOIN auth.users u ON u.id <> task.assignee_id
    WHERE (u.id = task.backup_id OR lower(u.raw_app_meta_data ->> 'role') = (SELECT role FROM first_role))
      AND (u.banned_until IS NULL OR u.banned_until <= p_now)
  )
  SELECT p.id
  FROM people p
  WHERE (p.designated AND p.asked_at IS NULL AND (p.role IN ('supervisor', 'maintenance supervisor') OR (p.working AND NOT public.person_busy(p.id, NULL, p_now))))
     OR (p.role = (SELECT role FROM first_role) AND p.role IN ('worker', 'driver') AND p.same_branch AND p.working AND NOT public.person_busy(p.id, NULL, p_now))
  ORDER BY (p.designated AND p.asked_at IS NULL) DESC, p.asked_at NULLS FIRST,
           (SELECT max(o.offered_at) FROM public.assigned_task_offers o WHERE o.user_id = p.id) NULLS FIRST, p.id
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.assigned_task_next_person(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- Closes the task's lapsed offer and asks the next person. Without anybody
-- eligible the task stays with its person (who may still accept) and is tried
-- again on the next run. Callers hold the 'suc-task-offers' lock. True when moved.
CREATE OR REPLACE FUNCTION public.assigned_task_lapse(p_task uuid, p_now timestamptz)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_task public.assigned_tasks%ROWTYPE;
  v_next uuid;
BEGIN
  SELECT * INTO v_task FROM public.assigned_tasks WHERE id = p_task FOR UPDATE;
  IF NOT FOUND OR v_task.status <> 'new' OR v_task.accept_by IS NULL OR v_task.accepted_at IS NOT NULL OR v_task.accept_by > p_now THEN
    RETURN false;
  END IF;
  UPDATE public.assigned_task_offers
     SET status = 'expired', resolved_at = p_now, penalty_stars = CASE WHEN position = 1 AND was_available THEN 1 ELSE 0 END
   WHERE task_id = p_task AND status = 'pending';
  v_next := public.assigned_task_next_person(p_task, p_now);
  IF v_next IS NULL THEN RETURN false; END IF;
  PERFORM set_config('suc.task_offer', 'on', true);
  UPDATE public.assigned_tasks
     SET assignee_id = v_next, backup_id = nullif(backup_id, v_next), accept_by = p_now + interval '10 minutes'
   WHERE id = p_task;
  PERFORM set_config('suc.task_offer', '', true);
  INSERT INTO public.assigned_task_offers (task_id, user_id, position, offered_at, expires_at, was_available)
  SELECT p_task, v_next, max(o.position) + 1, p_now, p_now + interval '10 minutes', true
  FROM public.assigned_task_offers o WHERE o.task_id = p_task;
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.assigned_task_lapse(uuid, timestamptz) FROM PUBLIC, anon, authenticated, service_role;

-- The person accepts. Returns 'accepted' (also when already accepted by them),
-- 'expired' (time ran out and the task moved on), 'waiting' (their shift has not
-- begun), 'busy' (another task is active), 'moved' or 'not_found'.
-- The outcome is returned, not raised, so a lapse found here is kept.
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

-- Every minute: offers each waiting task whose person's shift has begun (their 10
-- minutes start now), then moves on each task whose time to accept ran out.
-- Returns how many moved.
CREATE OR REPLACE FUNCTION public.task_offer_monitor_run(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_id uuid;
  v_person uuid;
  v_moved integer := 0;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('suc-task-offers')) THEN RETURN 0; END IF;
  FOR v_id, v_person IN
    SELECT id, assignee_id FROM public.assigned_tasks WHERE awaits_shift ORDER BY created_at, id FOR UPDATE
  LOOP
    CONTINUE WHEN NOT public.person_working(v_person, p_now);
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

-- ── 4. Holds ────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.work_task_holds (
  id              uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  report_id       uuid        NOT NULL REFERENCES public.worker_work_reports (id) ON DELETE CASCADE,
  worker_id       uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  needs_approval  boolean     NOT NULL,
  status          text        NOT NULL CHECK (status IN ('requested', 'granted', 'rejected', 'cancelled')),
  -- Why the Worker asks, required for every hold.
  reason          text        NOT NULL CHECK (char_length(reason) BETWEEN 2 AND 500 AND reason = btrim(reason)),
  requested_at    timestamptz NOT NULL DEFAULT now(),
  decided_by      uuid        REFERENCES auth.users (id) ON DELETE RESTRICT,
  decided_at      timestamptz,
  started_at      timestamptz,
  -- Planned end (15 minutes after the start); ended_at: resumed or finished earlier.
  ends_at         timestamptz,
  ended_at        timestamptz,
  -- Length of the hold: 15 minutes, or less when it ended earlier; NULL when it never took place.
  held_seconds    integer     GENERATED ALWAYS AS (extract(epoch FROM coalesce(ended_at, ends_at) - started_at)::integer) STORED,
  CONSTRAINT work_task_holds_granted CHECK ((status = 'granted') = (started_at IS NOT NULL) AND (started_at IS NULL) = (ends_at IS NULL)),
  CONSTRAINT work_task_holds_length CHECK (ends_at IS NULL OR ends_at = started_at + interval '15 minutes'),
  CONSTRAINT work_task_holds_ended CHECK (ended_at IS NULL OR (started_at IS NOT NULL AND ended_at BETWEEN started_at AND ends_at)),
  CONSTRAINT work_task_holds_decided CHECK ((decided_at IS NULL) = (decided_by IS NULL) AND (decided_by IS NULL OR decided_by <> worker_id)),
  CONSTRAINT work_task_holds_approval CHECK (NOT needs_approval OR status IN ('requested', 'cancelled') OR decided_at IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS work_task_holds_one_free ON public.work_task_holds (report_id, worker_id) WHERE NOT needs_approval;
CREATE UNIQUE INDEX IF NOT EXISTS work_task_holds_one_request ON public.work_task_holds (report_id, worker_id) WHERE status = 'requested';
CREATE INDEX IF NOT EXISTS work_task_holds_requests_idx ON public.work_task_holds (requested_at) WHERE status = 'requested';
CREATE INDEX IF NOT EXISTS work_task_holds_worker_idx ON public.work_task_holds (worker_id, decided_at DESC) WHERE decided_at IS NOT NULL;
ALTER TABLE public.work_task_holds ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_task_holds FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.work_task_holds FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.work_task_holds TO service_role;

-- The Worker puts their task in progress on hold. Returns 'granted' (first hold) or 'requested' (needs approval).
CREATE OR REPLACE FUNCTION public.work_hold_add(p_report uuid, p_worker uuid, p_reason text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_status text;
  v_first boolean;
  v_reason text := btrim(coalesce(p_reason, ''));
BEGIN
  IF char_length(v_reason) NOT BETWEEN 2 AND 500 THEN RAISE EXCEPTION 'suc:reason' USING ERRCODE = 'P0001'; END IF;
  SELECT status INTO v_status FROM public.worker_work_reports WHERE id = p_report AND worker_id = p_worker FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'suc:not_found' USING ERRCODE = 'P0001'; END IF;
  IF v_status <> 'in_progress' THEN RAISE EXCEPTION 'suc:not_active' USING ERRCODE = 'P0001'; END IF;
  IF EXISTS (SELECT 1 FROM public.work_task_holds WHERE report_id = p_report AND status = 'granted' AND ended_at IS NULL AND ends_at > now()) THEN
    RAISE EXCEPTION 'suc:on_hold' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.work_task_holds WHERE report_id = p_report AND status = 'requested') THEN
    RAISE EXCEPTION 'suc:pending' USING ERRCODE = 'P0001';
  END IF;
  v_first := NOT EXISTS (SELECT 1 FROM public.work_task_holds WHERE report_id = p_report AND worker_id = p_worker AND NOT needs_approval);
  INSERT INTO public.work_task_holds (report_id, worker_id, reason, needs_approval, status, started_at, ends_at)
  VALUES (p_report, p_worker, v_reason, NOT v_first, CASE WHEN v_first THEN 'granted' ELSE 'requested' END,
          CASE WHEN v_first THEN now() END, CASE WHEN v_first THEN now() + interval '15 minutes' END);
  RETURN CASE WHEN v_first THEN 'granted' ELSE 'requested' END;
END;
$$;
REVOKE ALL ON FUNCTION public.work_hold_add(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.work_hold_add(uuid, uuid, text) TO service_role;

-- The Admin or Follow-up decides a requested hold (permission checked by the app); it starts at approval.
CREATE OR REPLACE FUNCTION public.work_hold_decide(p_hold uuid, p_actor uuid, p_approve boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_report uuid;
  v_hold public.work_task_holds%ROWTYPE;
BEGIN
  -- The task first, then the hold: the same order as adding a hold and finishing the task.
  SELECT report_id INTO v_report FROM public.work_task_holds WHERE id = p_hold;
  IF NOT FOUND OR p_approve IS NULL THEN RAISE EXCEPTION 'suc:not_found' USING ERRCODE = 'P0001'; END IF;
  PERFORM 1 FROM public.worker_work_reports WHERE id = v_report FOR UPDATE;
  SELECT * INTO v_hold FROM public.work_task_holds WHERE id = p_hold FOR UPDATE;
  IF v_hold.status <> 'requested' THEN RAISE EXCEPTION 'suc:decided' USING ERRCODE = 'P0001'; END IF;
  IF v_hold.worker_id = p_actor THEN RAISE EXCEPTION 'suc:own_request' USING ERRCODE = 'P0001'; END IF;
  UPDATE public.work_task_holds
     SET status = CASE WHEN p_approve THEN 'granted' ELSE 'rejected' END, decided_by = p_actor, decided_at = now(),
         started_at = CASE WHEN p_approve THEN now() END, ends_at = CASE WHEN p_approve THEN now() + interval '15 minutes' END
   WHERE id = p_hold;
END;
$$;
REVOKE ALL ON FUNCTION public.work_hold_decide(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.work_hold_decide(uuid, uuid, boolean) TO service_role;

-- The Worker resumes before the 15 minutes are over. False when no hold is running.
CREATE OR REPLACE FUNCTION public.work_hold_resume(p_report uuid, p_worker uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.worker_work_reports WHERE id = p_report AND worker_id = p_worker FOR UPDATE;
  UPDATE public.work_task_holds SET ended_at = now()
   WHERE report_id = p_report AND worker_id = p_worker AND status = 'granted' AND ended_at IS NULL AND ends_at > now();
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.work_hold_resume(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.work_hold_resume(uuid, uuid) TO service_role;

-- A task that is finished or cancelled ends its running hold and drops its request.
CREATE OR REPLACE FUNCTION public.work_task_holds_close()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.work_task_holds SET ended_at = now() WHERE report_id = NEW.id AND status = 'granted' AND ended_at IS NULL AND ends_at > now();
  UPDATE public.work_task_holds SET status = 'cancelled' WHERE report_id = NEW.id AND status = 'requested';
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.work_task_holds_close() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER work_task_holds_close
  AFTER UPDATE ON public.worker_work_reports
  FOR EACH ROW WHEN (OLD.status = 'in_progress' AND NEW.status <> 'in_progress') EXECUTE FUNCTION public.work_task_holds_close();

-- ── 5. Trips left open ──────────────────────────────────────────────────────
-- NULL: ended by the traveler (or by its maintenance card), as before.
ALTER TABLE public.trips
  ADD COLUMN IF NOT EXISTS close_reason text,
  ADD COLUMN IF NOT EXISTS closed_by    uuid REFERENCES auth.users (id) ON DELETE RESTRICT;
ALTER TABLE public.trips DROP CONSTRAINT IF EXISTS trips_close_reason_check;
ALTER TABLE public.trips ADD CONSTRAINT trips_close_reason_check CHECK (
  (close_reason IS NULL OR (close_reason IN ('monitoring', 'auto') AND ended_at IS NOT NULL))
  AND (closed_by IS NOT NULL) = (close_reason IS NOT DISTINCT FROM 'monitoring'));

-- Every minute: closes trips open for 5 hours, at their 5-hour mark. Returns how many.
CREATE OR REPLACE FUNCTION public.trip_monitor_run(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_drivers uuid[];
BEGIN
  WITH closed AS (
    UPDATE public.trips SET ended_at = started_at + interval '5 hours', close_reason = 'auto'
     WHERE ended_at IS NULL AND started_at <= p_now - interval '5 hours'
    RETURNING driver_id
  )
  SELECT coalesce(array_agg(driver_id), '{}') INTO v_drivers FROM closed;
  UPDATE public.tracking_state SET deviated = false WHERE user_id = ANY (v_drivers) AND deviated;
  RETURN cardinality(v_drivers);
END;
$$;
REVOKE ALL ON FUNCTION public.trip_monitor_run(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trip_monitor_run(timestamptz) TO service_role;

-- ── 6. Personal notes ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.personal_notes (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  author_id   uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  body        text        NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000 AND body = btrim(body)),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS personal_notes_author_idx ON public.personal_notes (author_id, created_at DESC);
ALTER TABLE public.personal_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.personal_notes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.personal_notes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.personal_notes TO service_role;
REVOKE UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.personal_notes FROM service_role;

-- ── 7. Driver evaluations ───────────────────────────────────────────────────
-- Scope 'drivers': chosen Drivers, held in worker_ids, ranked together.
ALTER TABLE public.branch_evaluations DROP CONSTRAINT IF EXISTS branch_evaluations_scope;
ALTER TABLE public.branch_evaluations
  ADD CONSTRAINT branch_evaluations_scope CHECK (
    array_position(branch_ids, NULL) IS NULL AND array_position(worker_ids, NULL) IS NULL
    AND CASE scope
      WHEN 'branches' THEN cardinality(branch_ids) <= 200 AND cardinality(worker_ids) = 0
      WHEN 'workers'  THEN cardinality(worker_ids) BETWEEN 1 AND 500 AND cardinality(branch_ids) = 0
      WHEN 'drivers'  THEN cardinality(worker_ids) BETWEEN 1 AND 500 AND cardinality(branch_ids) = 0
      ELSE false END);

-- What Drivers finished in a period: assigned tasks they completed, and trips
-- they ended themselves that served no assigned task (a task's trips are part of
-- the task). On time: before the due date, or the expected arrival.
CREATE OR REPLACE FUNCTION public.evaluation_driver_buckets(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (driver_id uuid, day text, task_type text, on_time boolean, tasks integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT f.driver_id, to_char(f.finished_at AT TIME ZONE 'Asia/Riyadh', 'YYYY-MM-DD'), f.task_type, f.finished_at <= f.due, count(*)::integer
  FROM (
    SELECT a.completed_by AS driver_id, a.completed_at AS finished_at, a.task_type::text AS task_type, a.due_at AS due
    FROM public.assigned_tasks a WHERE a.status = 'completed' AND a.completed_at >= p_from AND a.completed_at < p_to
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

-- ── 8. Schedule ─────────────────────────────────────────────────────────────
SELECT cron.schedule('suc-task-offers', '* * * * *', 'SELECT public.task_offer_monitor_run();');
SELECT cron.schedule('suc-trip-monitor', '* * * * *', 'SELECT public.trip_monitor_run();');

COMMIT;

-- Rollback (holds, notes, shift schedules, Driver evaluations and acceptance history are
-- lost; trips already closed and tasks already reassigned stay as they are):
--   BEGIN;
--   SELECT cron.unschedule('suc-task-offers'); SELECT cron.unschedule('suc-trip-monitor');
--   DROP TRIGGER work_task_holds_close ON public.worker_work_reports; DROP TRIGGER worker_work_reports_one_active ON public.worker_work_reports;
--   DROP TRIGGER trips_one_active ON public.trips;
--   DROP TRIGGER assigned_tasks_first_offer ON public.assigned_tasks; DROP TRIGGER assigned_tasks_withdraw_offer ON public.assigned_tasks;
--   re-create assigned_tasks_guard_insert from 20261209180000 and assigned_tasks_guard_update from 20261212160000;
--   DROP FUNCTION public.work_task_holds_close(), public.work_hold_resume(uuid, uuid), public.work_hold_decide(uuid, uuid, boolean),
--     public.work_hold_add(uuid, uuid, text), public.trip_monitor_run(timestamptz), public.task_offer_monitor_run(timestamptz),
--     public.assigned_task_accept(uuid, uuid), public.assigned_task_lapse(uuid, timestamptz), public.assigned_task_next_person(uuid, timestamptz),
--     public.assigned_tasks_withdraw_offer(), public.assigned_tasks_first_offer(), public.people_availability(uuid[]), public.person_busy(uuid, uuid, timestamptz),
--     public.trips_one_active(), public.worker_work_reports_one_active(), public.active_task_guard(uuid, uuid), public.person_task_lock(uuid),
--     public.person_active_tasks(uuid), public.person_next_shift(uuid, timestamptz), public.person_working(uuid, timestamptz),
--     public.evaluation_driver_buckets(timestamptz, timestamptz);
--   DELETE FROM public.branch_evaluations WHERE scope = 'drivers'; re-create branch_evaluations_scope from 20261220090000;
--   DROP INDEX public.assigned_tasks_started_by_idx;
--   DROP TABLE public.personal_notes, public.work_task_holds, public.assigned_task_offers, public.person_shifts;
--   ALTER TABLE public.trips DROP CONSTRAINT trips_close_reason_check, DROP COLUMN closed_by, DROP COLUMN close_reason;
--   ALTER TABLE public.assigned_tasks DROP CONSTRAINT assigned_tasks_acceptance_shape,
--     DROP COLUMN multi_day_maintenance, DROP COLUMN awaits_shift, DROP COLUMN accepted_by, DROP COLUMN accepted_at, DROP COLUMN accept_by;
--   COMMIT;
