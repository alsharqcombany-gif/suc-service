-- Applications Department (قسم التطبيقات), user request 2026-12-22.
--
-- A new office role, `applications`, owns the Drivers and their trips in every
-- branch. The Follow-up Department keeps the other travelers (Maintenance
-- Supervisors, Workers) and no longer sees any Driver trip, position, camera,
-- alert, road incident or live signal. Decisions confirmed by the user:
-- Driver trips only; every branch; it reaches Drivers, Admin and Follow-up in
-- Communications; it can be requested at sign-up (the Admin still approves).
--
--   1. Role allowlists accept the new role (audit actor names, registration
--      requests, branch options, communication contacts).
--   2. trips.traveler_role: the role of the account on the trip, set by the
--      database at insert (never by a client), backfilled for every existing
--      trip from the account's current role. Indexed for the monitoring reads.
--      No trip, position or history row is changed or deleted.
--   3. trip_monitor_role(): the department that monitors a traveler role.
--   4. Live camera: a viewer watches only travelers of its own department
--      (Admin and Developer: everyone).
--   5. Communications reach for the new role.
--   6. Live updates: trips and road incidents signal the traveler's department
--      ('monitor'); the new role has its own topic, which the Developer hears.
--
-- The application enforces the same split with `travelerRolesFor` (permissions
-- `trips:monitor-drivers` / `trips:monitor-staff`). Requires 20261221210000.
-- Apply BEFORE deploying the app version that reads trips.traveler_role (the
-- previous version ignores the column, so applying first is safe).
-- Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Role allowlists ──────────────────────────────────────────────────────
ALTER TABLE public.audit_events DROP CONSTRAINT IF EXISTS audit_events_actor_role_check;
ALTER TABLE public.audit_events ADD CONSTRAINT audit_events_actor_role_check
  CHECK (actor_role IN ('Admin', 'Follow-up Department', 'Maintenance Supervisor', 'Worker', 'Driver', 'Car Wash', 'Applications Department', 'Developer'));

-- The requested role is informational; the Admin chooses the role at approval.
DO $$
DECLARE
  v_name text;
BEGIN
  FOR v_name IN
    SELECT c.conname FROM pg_constraint c
    WHERE c.conrelid = 'public.registration_requests'::regclass AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) LIKE '%requested_role%'
  LOOP
    EXECUTE format('ALTER TABLE public.registration_requests DROP CONSTRAINT %I', v_name);
  END LOOP;
END;
$$;
ALTER TABLE public.registration_requests ADD CONSTRAINT registration_requests_requested_role_check
  CHECK (requested_role IN ('followup', 'supervisor', 'worker', 'driver', 'applications'));

CREATE OR REPLACE FUNCTION public.branch_options()
RETURNS TABLE (id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT b.id, b.name
  FROM public.branches b
  WHERE b.status <> 'inactive'
    AND (SELECT public.request_app_role()) IN ('admin', 'followup', 'supervisor', 'worker', 'driver', 'carwash', 'applications', 'developer')
  ORDER BY b.name;
$$;
REVOKE ALL ON FUNCTION public.branch_options() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.branch_options() TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_communication_role_allowed(p_role text)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(p_role IN ('admin', 'followup', 'supervisor', 'worker', 'driver', 'carwash', 'applications', 'developer'), false);
$$;
REVOKE ALL ON FUNCTION public.admin_communication_role_allowed(text) FROM PUBLIC, anon, authenticated;

-- ── 2. Traveler role on each trip ───────────────────────────────────────────
ALTER TABLE public.trips ADD COLUMN IF NOT EXISTS traveler_role text;

CREATE OR REPLACE FUNCTION public.trips_set_traveler_role()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  -- Always the account's server-held role: a value sent by a client is ignored.
  IF TG_OP = 'INSERT' OR NEW.driver_id IS DISTINCT FROM OLD.driver_id OR NEW.traveler_role IS DISTINCT FROM OLD.traveler_role THEN
    SELECT nullif(lower(u.raw_app_meta_data ->> 'role'), '') INTO NEW.traveler_role FROM auth.users u WHERE u.id = NEW.driver_id;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.trips_set_traveler_role() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trips_set_traveler_role ON public.trips;
CREATE TRIGGER trips_set_traveler_role
  BEFORE INSERT OR UPDATE OF driver_id, traveler_role ON public.trips
  FOR EACH ROW EXECUTE FUNCTION public.trips_set_traveler_role();

-- Backfill: only rows still without a value (re-running changes nothing). The
-- updated_at trigger is not bypassed; ended trips stay ended.
UPDATE public.trips t SET traveler_role = nullif(lower(u.raw_app_meta_data ->> 'role'), '')
FROM auth.users u
WHERE u.id = t.driver_id AND t.traveler_role IS NULL;

CREATE INDEX IF NOT EXISTS trips_traveler_started_idx ON public.trips (traveler_role, started_at DESC);
CREATE INDEX IF NOT EXISTS trips_traveler_open_idx ON public.trips (traveler_role, started_at) WHERE ended_at IS NULL;

-- ── 3. Monitoring department of a traveler ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.trip_monitor_role(p_traveler_role text)
RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE
    WHEN p_traveler_role = 'driver' THEN 'applications'
    WHEN p_traveler_role IN ('supervisor', 'worker') THEN 'followup'
    ELSE NULL
  END;
$$;
REVOKE ALL ON FUNCTION public.trip_monitor_role(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.trip_monitor_role(text) TO authenticated, service_role;

-- ── 4. Live camera viewers ──────────────────────────────────────────────────
-- SECURITY DEFINER to read the publisher's role; the viewer's role still comes
-- from its verified token. Topic: live-camera:<publisher id>.
CREATE OR REPLACE FUNCTION public.live_camera_can_view(p_topic text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL
    AND p_topic ~ '^live-camera:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND CASE (SELECT public.request_app_role())
      WHEN 'admin' THEN true
      WHEN 'developer' THEN true
      WHEN 'followup' THEN coalesce((
        SELECT public.trip_monitor_role(lower(u.raw_app_meta_data ->> 'role')) = 'followup'
        FROM auth.users u WHERE u.id = substr(p_topic, 13)::uuid), false)
      WHEN 'applications' THEN coalesce((
        SELECT public.trip_monitor_role(lower(u.raw_app_meta_data ->> 'role')) = 'applications'
        FROM auth.users u WHERE u.id = substr(p_topic, 13)::uuid), false)
      ELSE false
    END;
$$;
REVOKE ALL ON FUNCTION public.live_camera_can_view(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.live_camera_can_view(text) TO authenticated;

-- ── 5. Communications reach ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_communication_pair_allowed(p_caller uuid, p_contact uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH pair AS (
    SELECT a.id AS a_id, b.id AS b_id,
           coalesce(a.raw_app_meta_data ->> 'role', '') AS ra,
           coalesce(b.raw_app_meta_data ->> 'role', '') AS rb
    FROM auth.users a, auth.users b
    WHERE a.id = p_caller AND b.id = p_contact
  )
  SELECT CASE
    -- The Developer talks with Admins only.
    WHEN 'developer' IN (ra, rb) THEN 'admin' IN (ra, rb)
    -- The Applications Department (2026-12-22): Drivers of every branch, Admin, and Follow-up; nobody else.
    WHEN ra = 'applications' THEN rb IN ('driver', 'admin', 'followup')
    WHEN rb = 'applications' THEN ra IN ('driver', 'admin', 'followup')
    -- A Worker, Driver, or Car Wash account is involved.
    WHEN ra IN ('worker', 'driver', 'carwash') OR rb IN ('worker', 'driver', 'carwash') THEN CASE
      WHEN 'admin' IN (ra, rb) THEN true
      WHEN ra = 'carwash' AND rb IN ('carwash', 'worker')
        THEN public.branch_is_sakaka(public.account_branch_id(a_id)) AND public.branch_is_sakaka(public.account_branch_id(b_id))
      WHEN rb = 'carwash' AND ra IN ('carwash', 'worker')
        THEN public.branch_is_sakaka(public.account_branch_id(a_id)) AND public.branch_is_sakaka(public.account_branch_id(b_id))
      WHEN 'carwash' IN (ra, rb) THEN false
      WHEN ra IN ('worker', 'driver', 'supervisor') AND rb IN ('worker', 'driver', 'supervisor')
        THEN public.account_branch_id(a_id) IS NOT NULL AND public.account_branch_id(a_id) = public.account_branch_id(b_id)
      ELSE false
    END
    WHEN ra = 'supervisor' AND rb = 'supervisor'
      THEN public.account_branch_id(a_id) IS NOT NULL AND public.account_branch_id(a_id) = public.account_branch_id(b_id)
    ELSE true
  END
  FROM pair;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_pair_allowed(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- ── 6. Live updates ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.live_signal_row()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_new jsonb := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END;
  v_old jsonb := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END;
  v_row jsonb := coalesce(v_new, v_old);
  v_card uuid := CASE WHEN TG_TABLE_NAME = 'maintenance_cards' THEN v_row ->> 'id' ELSE coalesce(v_row ->> 'card_id', v_row ->> 'maintenance_card_id') END;
  v_vehicle uuid := CASE WHEN TG_TABLE_NAME = 'vehicles' THEN v_row ->> 'id' ELSE v_row ->> 'vehicle_id' END;
  v_branch uuid := v_row ->> 'branch_id';
  v_center uuid := CASE WHEN TG_TABLE_NAME = 'maintenance_centers' THEN v_row ->> 'id' ELSE v_row ->> 'maintenance_center_id' END;
  v_person uuid := coalesce(v_row ->> 'driver_id', v_row ->> 'worker_id', v_row ->> 'responsible_id', v_row ->> 'user_id');
  v_detail jsonb;
  v_key text;
  v_to text;
  -- 'monitor' in the roles argument: the department that monitors the row's traveler (2026-12-22).
  v_traveler text;
BEGIN
  -- A save that changed nothing (only the automatic time of change) is not news.
  IF TG_OP = 'UPDATE' AND v_new - 'updated_at' = v_old - 'updated_at' THEN
    RETURN NULL;
  END IF;
  -- Lines of a card (events, checklist, extension requests) carry its id only.
  IF v_card IS NOT NULL AND v_branch IS NULL AND TG_TABLE_NAME <> 'maintenance_cards' AND TG_ARGV[2] = 'branch' THEN
    SELECT c.vehicle_id, c.branch_id, c.maintenance_center_id INTO v_vehicle, v_branch, v_center FROM public.maintenance_cards c WHERE c.id = v_card;
  END IF;
  v_detail := jsonb_strip_nulls(jsonb_build_object('branch', v_branch, 'refs', to_jsonb(array_remove(ARRAY[v_card, v_vehicle, v_center, v_person], NULL))));
  v_key := coalesce(v_vehicle, v_card, v_center, (v_row ->> 'id')::uuid, v_person)::text;

  IF strpos(',' || TG_ARGV[1] || ',', ',monitor,') > 0 THEN
    IF TG_TABLE_NAME = 'trips' THEN
      v_traveler := v_row ->> 'traveler_role';
    ELSIF v_row ->> 'trip_id' IS NOT NULL THEN
      SELECT t.traveler_role INTO v_traveler FROM public.trips t WHERE t.id = (v_row ->> 'trip_id')::uuid;
    END IF;
  END IF;
  FOR v_to IN SELECT r FROM unnest(string_to_array(nullif(TG_ARGV[1], ''), ',')) AS r LOOP
    IF v_to = 'monitor' THEN
      -- A trip, or a road incident: the traveler's department. A maintenance delay: Follow-up.
      v_to := CASE WHEN TG_TABLE_NAME = 'trips' OR v_row ->> 'trip_id' IS NOT NULL THEN public.trip_monitor_role(v_traveler) ELSE 'followup' END;
      CONTINUE WHEN v_to IS NULL;
    END IF;
    PERFORM public.live_send('live:role:' || v_to, TG_ARGV[0], v_key, v_detail);
  END LOOP;
  IF TG_ARGV[2] = 'branch' THEN
    -- A record moved between branches: each branch hears only that something changed there.
    FOR v_to IN SELECT DISTINCT b FROM unnest(ARRAY[v_branch::text, v_old ->> 'branch_id']) AS b WHERE b IS NOT NULL LOOP
      PERFORM public.live_send('live:branch:' || v_to, TG_ARGV[0], v_key,
        CASE WHEN v_to = v_branch::text THEN v_detail ELSE '{}'::jsonb END);
    END LOOP;
  END IF;
  FOR i IN 3 .. TG_NARGS - 1 LOOP
    FOR v_to IN
      SELECT DISTINCT p.id
      FROM unnest(ARRAY[v_new -> TG_ARGV[i], v_old -> TG_ARGV[i]]) AS c (value)
      CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(c.value) = 'array' THEN c.value ELSE jsonb_build_array(c.value) END) AS p (id)
      WHERE p.id IS NOT NULL
    LOOP
      -- One per area: their pages show their own records together.
      PERFORM public.live_send('live:user:' || v_to, TG_ARGV[0], NULL, NULL);
    END LOOP;
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'live signal failed: %', SQLSTATE;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.live_signal_row() FROM PUBLIC, anon, authenticated;

-- Trips and delays: 'monitor' replaces 'followup' (a maintenance delay still goes to Follow-up).
DO $$
DECLARE
  v record;
  v_args text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    ('trips',  'trips',  'admin,monitor', '-',      ARRAY['driver_id']),
    ('delays', 'delays', 'admin,monitor', 'branch', ARRAY['responsible_id'])
  ) AS t (tbl, area, roles, branch, people)
  LOOP
    SELECT string_agg(quote_literal(a), ', ' ORDER BY n) INTO v_args
    FROM unnest(ARRAY[v.area, v.roles, v.branch] || v.people) WITH ORDINALITY AS a (a, n);
    EXECUTE format('CREATE OR REPLACE TRIGGER live_signal_insert AFTER INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.live_signal_row(%s)', v.tbl, v_args);
    EXECUTE format('CREATE OR REPLACE TRIGGER live_signal_delete AFTER DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.live_signal_row(%s)', v.tbl, v_args);
    EXECUTE format('CREATE OR REPLACE TRIGGER live_signal_update AFTER UPDATE ON public.%I FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION public.live_signal_row(%s)', v.tbl, v_args);
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.live_topics()
RETURNS text[]
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN me.id IS NULL OR me.role IS NULL THEN '{}'::text[] ELSE
    ARRAY['live:user:' || me.id::text]
    || CASE me.role
         WHEN 'admin' THEN ARRAY['live:role:admin']
         WHEN 'followup' THEN ARRAY['live:role:followup']
         WHEN 'applications' THEN ARRAY['live:role:applications']
         WHEN 'developer' THEN ARRAY['live:role:developer', 'live:role:admin', 'live:role:followup', 'live:role:applications']
         WHEN 'supervisor' THEN CASE WHEN me.branch IS NULL THEN '{}'::text[] ELSE ARRAY['live:branch:' || lower(me.branch)] END
         ELSE '{}'::text[]
       END
  END
  FROM (SELECT auth.uid() AS id, public.request_app_role() AS role, nullif(auth.jwt() -> 'app_metadata' ->> 'branch_id', '') AS branch) me;
$$;
REVOKE ALL ON FUNCTION public.live_topics() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.live_topics() TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';

-- Rollback (no data is lost; only the new column's values go):
--   1. Re-run the live_signal_row body, the trips/delays triggers ('admin,followup') and
--      live_topics from 20261221210000_live_updates_targeted.sql.
--   2. Re-run admin_communication_pair_allowed from 20261220230000_carwash_worker_communications.sql.
--   3. Re-run live_camera_can_view from 20261207090000_followup_pages.sql.
--   4. Re-run branch_options and admin_communication_role_allowed from 20261219140000_car_wash_role.sql,
--      and restore the audit_events and registration_requests checks without 'applications'
--      (move or reject any 'applications' rows first).
--   5. DROP TRIGGER trips_set_traveler_role ON public.trips; DROP FUNCTION public.trips_set_traveler_role();
--      DROP FUNCTION public.trip_monitor_role(text); DROP INDEX public.trips_traveler_started_idx, public.trips_traveler_open_idx;
--      ALTER TABLE public.trips DROP COLUMN traveler_role;
--   Deploy the app version without the Applications Department first.
