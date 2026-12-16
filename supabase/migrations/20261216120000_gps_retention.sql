-- GPS history retention: 30 days (user requirement, 2026-12-16).
--
-- A trip is a permanent business record; its GPS history is temporary tracking data.
-- Deleted after the retention period (default 30 days, `retention_settings.gps_history`):
--   public.location_reports  raw GPS points (the route drawn on the map)
--   public.tracking_events   geofence/stop events derived from those points
-- Never touched: public.trips (origin/destination, addresses, times, status, purpose, odometer,
-- links to cards and tasks), trip notes, delays and their events, photos, cards, tasks.
--
-- Runs daily from pg_cron as a PROCEDURE that commits after every batch (no long transaction,
-- no I/O burst: 5,000 rows per batch, 0.1 s pause), holds an advisory lock (no overlapping runs),
-- and records every run in `maintenance_job_runs` (rows deleted, duration, status) for the
-- Developer Dashboard. A run that dies midway stays `running`; the dashboard reports it as failed
-- after 2 hours, and the next run continues where it stopped (idempotent).
-- Note: procedures that COMMIT cannot be SECURITY DEFINER or carry SET search_path, so every name
-- is schema-qualified. Execution is revoked from every API role; only pg_cron (postgres) calls it.
--
-- Rollback: SELECT cron.unschedule('suc-gps-retention');
--           DROP PROCEDURE public.purge_gps_history(integer, integer);
--           (the two tables can stay; they hold only settings and run logs)

BEGIN;

CREATE TABLE IF NOT EXISTS public.retention_settings (
  key text PRIMARY KEY,
  days integer NOT NULL CHECK (days BETWEEN 1 AND 3650),
  description text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.retention_settings (key, days, description)
VALUES ('gps_history', 30, 'Raw GPS points and tracking events; trips themselves are permanent')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.maintenance_job_runs (
  id bigserial PRIMARY KEY,
  job text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  status text NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'skipped')),
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  error text
);
CREATE INDEX IF NOT EXISTS maintenance_job_runs_job_idx ON public.maintenance_job_runs (job, started_at DESC);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['retention_settings', 'maintenance_job_runs'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
  END LOOP;
END $$;
GRANT SELECT ON public.retention_settings, public.maintenance_job_runs TO service_role;
GRANT UPDATE (days, updated_at) ON public.retention_settings TO service_role;

-- Range deletes by time on the event table (location_reports already has location_reports_recorded_idx).
CREATE INDEX IF NOT EXISTS tracking_events_occurred_idx ON public.tracking_events (occurred_at);

CREATE OR REPLACE PROCEDURE public.purge_gps_history(p_batch integer DEFAULT 5000, p_max_batches integer DEFAULT 200)
LANGUAGE plpgsql
AS $$
DECLARE
  v_run bigint;
  v_days integer;
  v_cutoff timestamptz;
  v_n integer;
  v_points bigint := 0;
  v_events bigint := 0;
  v_batches integer := 0;
  v_t0 timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF NOT pg_catalog.pg_try_advisory_lock(pg_catalog.hashtext('suc-gps-retention')) THEN
    INSERT INTO public.maintenance_job_runs (job, status, finished_at, details)
    VALUES ('gps_retention', 'skipped', pg_catalog.now(), '{"reason":"another run holds the lock"}');
    COMMIT;
    RETURN;
  END IF;

  SELECT s.days INTO v_days FROM public.retention_settings s WHERE s.key = 'gps_history';
  v_days := coalesce(v_days, 30);
  v_cutoff := pg_catalog.now() - pg_catalog.make_interval(days => v_days);
  INSERT INTO public.maintenance_job_runs (job, status, details)
  VALUES ('gps_retention', 'running', pg_catalog.jsonb_build_object('days', v_days, 'cutoff', v_cutoff))
  RETURNING id INTO v_run;
  COMMIT;

  LOOP
    DELETE FROM public.location_reports
    WHERE id IN (SELECT l.id FROM public.location_reports l WHERE l.recorded_at < v_cutoff ORDER BY l.recorded_at LIMIT p_batch);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_points := v_points + v_n;
    v_batches := v_batches + 1;
    COMMIT;
    EXIT WHEN v_n < p_batch OR v_batches >= p_max_batches;
    PERFORM pg_catalog.pg_sleep(0.1);
  END LOOP;

  LOOP
    DELETE FROM public.tracking_events
    WHERE id IN (SELECT e.id FROM public.tracking_events e WHERE e.occurred_at < v_cutoff ORDER BY e.occurred_at LIMIT p_batch);
    GET DIAGNOSTICS v_n = ROW_COUNT;
    v_events := v_events + v_n;
    v_batches := v_batches + 1;
    COMMIT;
    EXIT WHEN v_n < p_batch OR v_batches >= p_max_batches;
    PERFORM pg_catalog.pg_sleep(0.1);
  END LOOP;

  UPDATE public.maintenance_job_runs
  SET status = 'succeeded',
      finished_at = pg_catalog.now(),
      details = details || pg_catalog.jsonb_build_object(
        'points_deleted', v_points,
        'events_deleted', v_events,
        'batches', v_batches,
        'complete', v_batches < p_max_batches,
        'duration_ms', round(extract(epoch FROM pg_catalog.clock_timestamp() - v_t0) * 1000))
  WHERE id = v_run;
  COMMIT;
  PERFORM pg_catalog.pg_advisory_unlock(pg_catalog.hashtext('suc-gps-retention'));
END;
$$;

REVOKE ALL ON PROCEDURE public.purge_gps_history(integer, integer) FROM PUBLIC, anon, authenticated, service_role;

COMMIT;

-- Daily at 02:45 UTC (05:45 Riyadh), before the working day. Outside the transaction above.
SELECT cron.schedule('suc-gps-retention', '45 2 * * *', 'CALL public.purge_gps_history()');
