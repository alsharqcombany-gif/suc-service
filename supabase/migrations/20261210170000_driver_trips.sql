-- Driver trips, odometer readings, and vehicles on assigned tasks.
--
-- Requested by the user on 2026-12-10. User decisions:
--   * Drivers take trips the same way Workers do: they start and end their
--     own trips, are tracked while a page is open, and share the near-live
--     camera with Admin/Follow-up during an open trip. The app grants Driver
--     `trips:own` and `tracking:report`.
--   * Odometer readings are required for Driver trips: at departure and at
--     arrival (arrival ≥ departure). Other roles do not record them.
--   * A departure reading may not be lower than the vehicle's last recorded
--     reading (the highest departure or arrival reading on any trip of that
--     vehicle). The app checks it first for a clear message; the trigger
--     below is the backstop and serializes starts per vehicle.
--   * Before setting off, a vehicle is assigned to the Driver for that trip:
--       - by the Admin, as an optional vehicle on an assigned task;
--       - by a Maintenance Supervisor, only from an open maintenance card
--         (move the vehicle to the workshop or bring it back);
--       - or by the Driver, choosing a vehicle of their own branch when they
--         start a trip themselves.
--
-- Contents:
--   1. trips: start_odometer_km, end_odometer_km (0–9,999,999; arrival ≥
--      departure) and assigned_task_id (the assigned task the trip serves);
--      trigger trips_odometer_floor (departure ≥ the vehicle's last reading).
--   2. assigned_tasks: vehicle_id and maintenance_card_id (a card requires its
--      vehicle). Both are fixed at creation like the other task details.
--   3. live_camera_can_publish: Driver may publish its own topic during an
--      open trip (same rule as Supervisor and Worker).
--
-- Access model unchanged: both tables stay server-only (RLS forced, no
-- policies, service_role only); the app authorizes every write.
--
-- Requires 20261209180000 (assigned_tasks) and 20261209090000 (live camera).
-- Apply BEFORE deploying the app version that uses these columns.
-- Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Trips ────────────────────────────────────────────────────────────────
ALTER TABLE public.trips
  ADD COLUMN IF NOT EXISTS start_odometer_km integer,
  ADD COLUMN IF NOT EXISTS end_odometer_km   integer,
  ADD COLUMN IF NOT EXISTS assigned_task_id  uuid REFERENCES public.assigned_tasks (id) ON DELETE RESTRICT;

ALTER TABLE public.trips DROP CONSTRAINT IF EXISTS trips_odometer_check;
ALTER TABLE public.trips ADD CONSTRAINT trips_odometer_check CHECK (
  (start_odometer_km IS NULL OR start_odometer_km BETWEEN 0 AND 9999999)
  AND (end_odometer_km IS NULL OR (end_odometer_km BETWEEN 0 AND 9999999 AND ended_at IS NOT NULL))
  AND (start_odometer_km IS NULL OR end_odometer_km IS NULL OR end_odometer_km >= start_odometer_km)
);
CREATE INDEX IF NOT EXISTS trips_assigned_task_idx ON public.trips (assigned_task_id) WHERE assigned_task_id IS NOT NULL;

-- Departure ≥ the vehicle's last recorded reading. Only inserts carry a
-- departure reading (the app never changes it later). The advisory lock makes
-- concurrent starts with the same vehicle check one after the other; each
-- check then sees the readings committed before it.
CREATE OR REPLACE FUNCTION public.trips_odometer_floor()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_last integer;
BEGIN
  IF NEW.start_odometer_km IS NULL OR NEW.vehicle_id IS NULL THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('trips_odometer_floor:' || NEW.vehicle_id::text, 0));
  -- GREATEST ignores NULLs, so a trip with only a departure reading still counts.
  SELECT max(greatest(t.start_odometer_km, t.end_odometer_km)) INTO v_last
    FROM public.trips t
   WHERE t.vehicle_id = NEW.vehicle_id
     AND (t.start_odometer_km IS NOT NULL OR t.end_odometer_km IS NOT NULL);
  IF v_last IS NOT NULL AND NEW.start_odometer_km < v_last THEN
    RAISE EXCEPTION 'departure odometer % is lower than the vehicle''s last recorded reading %', NEW.start_odometer_km, v_last
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.trips_odometer_floor() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER trips_odometer_floor
  BEFORE INSERT ON public.trips
  FOR EACH ROW EXECUTE FUNCTION public.trips_odometer_floor();

-- ── 2. Assigned tasks ───────────────────────────────────────────────────────
ALTER TABLE public.assigned_tasks
  ADD COLUMN IF NOT EXISTS vehicle_id          uuid REFERENCES public.vehicles (id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS maintenance_card_id uuid REFERENCES public.maintenance_cards (id) ON DELETE RESTRICT;

ALTER TABLE public.assigned_tasks DROP CONSTRAINT IF EXISTS assigned_tasks_card_needs_vehicle;
ALTER TABLE public.assigned_tasks ADD CONSTRAINT assigned_tasks_card_needs_vehicle CHECK (maintenance_card_id IS NULL OR vehicle_id IS NOT NULL);
CREATE INDEX IF NOT EXISTS assigned_tasks_card_idx ON public.assigned_tasks (maintenance_card_id) WHERE maintenance_card_id IS NOT NULL;

-- Same rule as before, with the vehicle and card added to the fixed details.
CREATE OR REPLACE FUNCTION public.assigned_tasks_guard_update()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF (NEW.id, NEW.branch_id, NEW.task_type, NEW.task_type_names, NEW.description, NEW.assignee_id, NEW.backup_id, NEW.created_by, NEW.created_at, NEW.vehicle_id, NEW.maintenance_card_id)
     IS DISTINCT FROM
     (OLD.id, OLD.branch_id, OLD.task_type, OLD.task_type_names, OLD.description, OLD.assignee_id, OLD.backup_id, OLD.created_by, OLD.created_at, OLD.vehicle_id, OLD.maintenance_card_id) THEN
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

-- ── 3. Live camera: Driver publishes during an open trip ────────────────────
CREATE OR REPLACE FUNCTION public.live_camera_can_publish(p_topic text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL
    AND p_topic = 'live-camera:' || auth.uid()::text
    AND (SELECT public.request_app_role()) IN ('supervisor', 'worker', 'driver', 'developer')
    AND EXISTS (
      SELECT 1 FROM public.trips t
      WHERE t.driver_id = auth.uid() AND t.ended_at IS NULL
    );
$$;
REVOKE ALL ON FUNCTION public.live_camera_can_publish(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.live_camera_can_publish(text) TO authenticated;

COMMIT;

-- Rollback (only while no row uses the new columns):
--   BEGIN;
--   re-create live_camera_can_publish with IN ('supervisor', 'worker', 'developer') (20261209090000);
--   re-create assigned_tasks_guard_update from 20261209180000;
--   ALTER TABLE public.assigned_tasks DROP CONSTRAINT assigned_tasks_card_needs_vehicle,
--     DROP COLUMN maintenance_card_id, DROP COLUMN vehicle_id;
--   DROP TRIGGER trips_odometer_floor ON public.trips; DROP FUNCTION public.trips_odometer_floor();
--   DROP INDEX public.trips_assigned_task_idx;
--   ALTER TABLE public.trips DROP CONSTRAINT trips_odometer_check,
--     DROP COLUMN assigned_task_id, DROP COLUMN end_odometer_km, DROP COLUMN start_odometer_km;
--   COMMIT;
