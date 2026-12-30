-- Periodic service reminders by the odometer (user request 2026-12-29).
--
-- Every vehicle is due for periodic service a set number of kilometres after its last one (5,000 at first; the Admin
-- changes it). The Maintenance Supervisor is told once when it comes near (500 km at first) and once when it is due.
--
--   1. vehicle_service_settings: one row, the two distances.
--   2. vehicle_services: per vehicle, the odometer at its last periodic service, and which reminder was sent.
--      No row: not known yet; the Supervisor enters it once.
--   3. vehicle_service_state(): last service, and the latest odometer reading recorded on a trip or a Worker's task.
--      The latest by time, not the highest: a mistyped reading is put right by the next one.
--   4. Closing a periodic maintenance card starts the count again from the vehicle's odometer.
--   5. vehicle_service_monitor_run(), every 15 minutes: sends the reminders. They are ordinary notifications about the
--      vehicle ('service:soon', 'service:due'; the app words them), to the branch's Supervisor, else the vehicle's.
--
-- Access model unchanged: RLS forced, no policies, service_role only.
-- EFFECT ON EXISTING DATA: none. No vehicle has a last service yet, so nothing is sent until one is entered or a periodic
-- card is closed. Works with the app version before this one. Apply BEFORE deploying the app version that reads it.
-- Rollback: end of file.

BEGIN;

-- ── 1. The Admin's distances ────────────────────────────────────────────────
CREATE TABLE public.vehicle_service_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  interval_km integer NOT NULL DEFAULT 5000 CHECK (interval_km BETWEEN 500 AND 100000),
  lead_km integer NOT NULL DEFAULT 500 CHECK (lead_km >= 0),
  updated_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vehicle_service_settings_lead CHECK (lead_km < interval_km)
);
INSERT INTO public.vehicle_service_settings DEFAULT VALUES;
ALTER TABLE public.vehicle_service_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicle_service_settings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.vehicle_service_settings FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, UPDATE ON public.vehicle_service_settings TO service_role;

-- ── 2. Each vehicle's last periodic service ─────────────────────────────────
CREATE TABLE public.vehicle_services (
  vehicle_id uuid PRIMARY KEY REFERENCES public.vehicles (id) ON DELETE CASCADE,
  last_km integer NOT NULL CHECK (last_km BETWEEN 0 AND 9999999),
  last_at timestamptz NOT NULL DEFAULT now(),
  -- The periodic card that recorded it; else the person who entered it.
  card_id uuid REFERENCES public.maintenance_cards (id) ON DELETE SET NULL,
  set_by uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  -- The reminder already sent since then: 0 none, 1 near, 2 due.
  reminded smallint NOT NULL DEFAULT 0 CHECK (reminded BETWEEN 0 AND 2)
);
CREATE INDEX vehicle_services_card_idx ON public.vehicle_services (card_id);
CREATE INDEX vehicle_services_set_by_idx ON public.vehicle_services (set_by);
CREATE INDEX vehicle_service_settings_updated_by_idx ON public.vehicle_service_settings (updated_by);
ALTER TABLE public.vehicle_services ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicle_services FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.vehicle_services FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.vehicle_services TO service_role;

-- ── 3. Where each vehicle stands ────────────────────────────────────────────
CREATE FUNCTION public.vehicle_service_state(p_vehicle_ids uuid[])
RETURNS TABLE (vehicle_id uuid, last_km integer, last_at timestamptz, current_km integer, read_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH asked AS (SELECT DISTINCT a.id FROM unnest(p_vehicle_ids) AS a (id)),
  readings AS (
    SELECT t.vehicle_id, t.start_odometer_km AS km, t.started_at AS at FROM public.trips t JOIN asked ON asked.id = t.vehicle_id
    UNION ALL
    SELECT t.vehicle_id, t.end_odometer_km, t.ended_at FROM public.trips t JOIN asked ON asked.id = t.vehicle_id
    UNION ALL
    SELECT r.vehicle_id, (r.readings #>> '{before,odometer}')::numeric::integer, r.started_at FROM public.worker_work_reports r JOIN asked ON asked.id = r.vehicle_id
    UNION ALL
    SELECT r.vehicle_id, coalesce(r.odometer_km, (r.readings #>> '{after,odometer}')::numeric::integer), r.completed_at FROM public.worker_work_reports r JOIN asked ON asked.id = r.vehicle_id
  ),
  latest AS (
    SELECT DISTINCT ON (x.vehicle_id) x.vehicle_id, x.km, x.at FROM readings x
    WHERE x.km IS NOT NULL AND x.at IS NOT NULL ORDER BY x.vehicle_id, x.at DESC, x.km DESC
  )
  SELECT asked.id, s.last_km, s.last_at, l.km, l.at
  FROM asked LEFT JOIN public.vehicle_services s ON s.vehicle_id = asked.id LEFT JOIN latest l ON l.vehicle_id = asked.id;
$$;
REVOKE ALL ON FUNCTION public.vehicle_service_state(uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.vehicle_service_state(uuid[]) TO service_role;

-- ── 4. A periodic card was closed: the count starts again ───────────────────
CREATE FUNCTION public.vehicle_service_done()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_km integer;
BEGIN
  SELECT s.current_km INTO v_km FROM public.vehicle_service_state(ARRAY[NEW.vehicle_id]) s;
  -- No reading of this vehicle yet: the Supervisor enters it.
  IF v_km IS NOT NULL THEN
    INSERT INTO public.vehicle_services (vehicle_id, last_km, last_at, card_id) VALUES (NEW.vehicle_id, v_km, now(), NEW.id)
    ON CONFLICT (vehicle_id) DO UPDATE SET last_km = excluded.last_km, last_at = excluded.last_at, card_id = excluded.card_id, set_by = NULL, reminded = 0;
  END IF;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.vehicle_service_done() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER vehicle_service_done AFTER UPDATE OF status ON public.maintenance_cards
  FOR EACH ROW WHEN (NEW.status = 'closed' AND OLD.status <> 'closed' AND NEW.fault_type = 'periodic')
  EXECUTE FUNCTION public.vehicle_service_done();

-- ── 5. The reminders ────────────────────────────────────────────────────────
CREATE FUNCTION public.vehicle_service_monitor_run()
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_sent integer := 0;
  v record;
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtextextended('vehicle_service_monitor_run', 0)) THEN
    RETURN 0;
  END IF;
  FOR v IN
    SELECT s.vehicle_id, s.reminded, p.plate_number, coalesce(b.supervisor_id, p.supervisor_id) AS supervisor_id,
           s.last_km + c.interval_km - st.current_km AS left_km, c.lead_km,
           EXISTS (SELECT 1 FROM public.maintenance_cards m WHERE m.vehicle_id = s.vehicle_id AND m.status = 'open' AND m.fault_type = 'periodic') AS in_hand
    FROM public.vehicle_services s
    CROSS JOIN public.vehicle_service_settings c
    JOIN public.vehicle_service_state((SELECT array_agg(k.vehicle_id) FROM public.vehicle_services k)) st ON st.vehicle_id = s.vehicle_id
    JOIN public.vehicles p ON p.id = s.vehicle_id
    LEFT JOIN public.branches b ON b.id = p.branch_id
    WHERE st.current_km IS NOT NULL
    FOR UPDATE OF s
  LOOP
    DECLARE
      v_level smallint := CASE WHEN v.left_km <= 0 THEN 2 WHEN v.left_km <= v.lead_km THEN 1 ELSE 0 END;
    BEGIN
      IF v_level < v.reminded THEN
        -- A corrected reading or a longer distance: it may be told again when its time comes.
        UPDATE public.vehicle_services s SET reminded = v_level WHERE s.vehicle_id = v.vehicle_id;
      ELSIF v_level > v.reminded AND NOT v.in_hand AND v.supervisor_id IS NOT NULL THEN
        INSERT INTO public.notifications (recipient_id, category, priority, title, body, entity_type, entity_id)
        VALUES (v.supervisor_id, 'maintenance', CASE v_level WHEN 2 THEN 'urgent' ELSE 'normal' END, CASE v_level WHEN 2 THEN 'service:due' ELSE 'service:soon' END,
                jsonb_build_object('plate', v.plate_number, 'km', abs(v.left_km))::text, 'vehicle', v.vehicle_id);
        UPDATE public.vehicle_services s SET reminded = v_level WHERE s.vehicle_id = v.vehicle_id;
        v_sent := v_sent + 1;
      END IF;
    END;
  END LOOP;
  RETURN v_sent;
END;
$$;
REVOKE ALL ON FUNCTION public.vehicle_service_monitor_run() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.vehicle_service_monitor_run() TO service_role;

SELECT cron.schedule('suc-vehicle-service', '*/15 * * * *', 'SELECT public.vehicle_service_monitor_run();');

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261229150000', 'vehicle_service_reminders') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (the last services entered are lost; reminders already sent stay):
--   BEGIN;
--   SELECT cron.unschedule('suc-vehicle-service');
--   DROP TRIGGER vehicle_service_done ON public.maintenance_cards;
--   DROP FUNCTION public.vehicle_service_monitor_run(), public.vehicle_service_done(), public.vehicle_service_state(uuid[]);
--   DROP TABLE public.vehicle_services, public.vehicle_service_settings;
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261229150000';
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;
