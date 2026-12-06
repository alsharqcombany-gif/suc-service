-- Maintenance Supervisor field tracking: GPS reports, detection events,
-- geofences, planned trip routes, and maintenance photos.
--
-- Decisions (user, 2026-12-06):
--   * Tracking runs in the Next.js app for Maintenance Supervisor accounts,
--     while a Supervisor page is open (browsers do not allow web pages to
--     track in the background).
--   * Geofences: an Admin-set point + radius on branches and maintenance
--     centers. A trip's planned route is the line from its start point to its
--     destination; deviation is measured from that line. No routing service.
--   * Defaults: a point every 30 s or 50 m; stop = within 50 m for 5+ min;
--     long stop at 30 min; deviation > 1 km; signal lost = no report for
--     5 min; location history kept 90 days. Thresholds live in
--     src/features/tracking/config.ts.
--   * Photos: private Storage bucket, each photo linked to a maintenance card.
--
-- Access model (unchanged): these tables are server-only. The app checks the
-- caller's permission, runs detection on the server, and writes with the
-- service role, so a client cannot skip detection by calling the API itself.
-- Saudi-only scope: every coordinate column has the Saudi bounding box CHECK.
--
-- Safe to re-run. Requires 20261205210000, 20261205220000, 20261205230000.
-- Rollback: see the end of this file.

BEGIN;

-- ── Geofences on branches and maintenance centers ───────────────────────────
ALTER TABLE public.branches
  ADD COLUMN IF NOT EXISTS latitude          numeric(9,6),
  ADD COLUMN IF NOT EXISTS longitude         numeric(9,6),
  ADD COLUMN IF NOT EXISTS geofence_radius_m integer;
ALTER TABLE public.maintenance_centers
  ADD COLUMN IF NOT EXISTS latitude          numeric(9,6),
  ADD COLUMN IF NOT EXISTS longitude         numeric(9,6),
  ADD COLUMN IF NOT EXISTS geofence_radius_m integer;

ALTER TABLE public.branches DROP CONSTRAINT IF EXISTS branches_geofence_check;
ALTER TABLE public.branches ADD CONSTRAINT branches_geofence_check CHECK (
  -- All three set, or none (num_nulls avoids a NULL result passing the CHECK).
  num_nulls(latitude, longitude, geofence_radius_m) IN (0, 3)
  AND (latitude IS NULL OR (latitude BETWEEN 16.0 AND 32.2 AND longitude BETWEEN 34.4 AND 55.7 AND geofence_radius_m BETWEEN 50 AND 5000))
);
ALTER TABLE public.maintenance_centers DROP CONSTRAINT IF EXISTS maintenance_centers_geofence_check;
ALTER TABLE public.maintenance_centers ADD CONSTRAINT maintenance_centers_geofence_check CHECK (
  -- All three set, or none (num_nulls avoids a NULL result passing the CHECK).
  num_nulls(latitude, longitude, geofence_radius_m) IN (0, 3)
  AND (latitude IS NULL OR (latitude BETWEEN 16.0 AND 32.2 AND longitude BETWEEN 34.4 AND 55.7 AND geofence_radius_m BETWEEN 50 AND 5000))
);

-- ── Planned trip route (start point → destination zone) ─────────────────────
-- `trips.driver_id` is the traveling account; for Supervisor trips it is the
-- Supervisor (the column name predates this use).
ALTER TABLE public.trips
  ADD COLUMN IF NOT EXISTS origin_latitude        numeric(9,6),
  ADD COLUMN IF NOT EXISTS origin_longitude       numeric(9,6),
  ADD COLUMN IF NOT EXISTS destination_latitude   numeric(9,6),
  ADD COLUMN IF NOT EXISTS destination_longitude  numeric(9,6),
  ADD COLUMN IF NOT EXISTS destination_branch_id  uuid REFERENCES public.branches (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS destination_center_id  uuid REFERENCES public.maintenance_centers (id) ON DELETE SET NULL;
ALTER TABLE public.trips DROP CONSTRAINT IF EXISTS trips_route_points_check;
ALTER TABLE public.trips ADD CONSTRAINT trips_route_points_check CHECK (
  ((origin_latitude IS NULL) = (origin_longitude IS NULL))
  AND ((destination_latitude IS NULL) = (destination_longitude IS NULL))
  AND (origin_latitude IS NULL OR (origin_latitude BETWEEN 16.0 AND 32.2 AND origin_longitude BETWEEN 34.4 AND 55.7))
  AND (destination_latitude IS NULL OR (destination_latitude BETWEEN 16.0 AND 32.2 AND destination_longitude BETWEEN 34.4 AND 55.7))
  AND NOT (destination_branch_id IS NOT NULL AND destination_center_id IS NOT NULL)
);
-- At most one open trip per traveling account.
CREATE UNIQUE INDEX IF NOT EXISTS trips_one_open_per_driver ON public.trips (driver_id) WHERE ended_at IS NULL;

-- ── Location reports: motion fields, idempotent retries, retention index ────
ALTER TABLE public.location_reports
  ADD COLUMN IF NOT EXISTS speed_mps    numeric(6,2) CHECK (speed_mps IS NULL OR speed_mps >= 0),
  ADD COLUMN IF NOT EXISTS heading_deg  numeric(5,1) CHECK (heading_deg IS NULL OR (heading_deg >= 0 AND heading_deg < 360));
CREATE UNIQUE INDEX IF NOT EXISTS location_reports_user_time_unique ON public.location_reports (user_id, recorded_at);
CREATE INDEX IF NOT EXISTS location_reports_recorded_idx ON public.location_reports (recorded_at);

-- ── Live tracking state, one row per tracked account ────────────────────────
-- `version` gives optimistic concurrency: two tabs reporting at once cannot
-- overwrite each other's detection state.
CREATE TABLE IF NOT EXISTS public.tracking_state (
  user_id            uuid        PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  status             text        NOT NULL CHECK (status IN ('active', 'paused', 'denied', 'gps_off', 'signal_lost', 'unsupported', 'ended')),
  status_at          timestamptz NOT NULL,
  last_latitude      numeric(9,6) CHECK (last_latitude IS NULL OR last_latitude BETWEEN 16.0 AND 32.2),
  last_longitude     numeric(9,6) CHECK (last_longitude IS NULL OR last_longitude BETWEEN 34.4 AND 55.7),
  last_accuracy_m    numeric(8,1),
  last_recorded_at   timestamptz,
  last_seen_at       timestamptz,
  anchor_latitude    numeric(9,6),
  anchor_longitude   numeric(9,6),
  anchor_started_at  timestamptz,
  anchor_last_at     timestamptz,
  stop_started_at    timestamptz,
  long_stop_alerted  boolean     NOT NULL DEFAULT false,
  inside_zones       text[]      NOT NULL DEFAULT '{}',
  deviated           boolean     NOT NULL DEFAULT false,
  version            integer     NOT NULL DEFAULT 0,
  updated_at         timestamptz NOT NULL DEFAULT now()
);

-- ── Detection events ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.tracking_events (
  id           bigint       GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      uuid         NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  trip_id      uuid         REFERENCES public.trips (id) ON DELETE SET NULL,
  kind         text         NOT NULL CHECK (kind IN (
                 'stop_started', 'stop_ended', 'long_stop',
                 'geofence_enter', 'geofence_exit',
                 'route_deviation', 'route_resumed',
                 'signal_lost', 'signal_restored',
                 'permission_denied', 'gps_off', 'tracking_paused', 'tracking_resumed', 'tracking_ended')),
  latitude     numeric(9,6) CHECK (latitude IS NULL OR latitude BETWEEN 16.0 AND 32.2),
  longitude    numeric(9,6) CHECK (longitude IS NULL OR longitude BETWEEN 34.4 AND 55.7),
  zone_type    text         CHECK (zone_type IS NULL OR zone_type IN ('branch', 'center')),
  zone_id      uuid,
  zone_name    text         CHECK (zone_name IS NULL OR char_length(zone_name) <= 200),
  duration_s   integer      CHECK (duration_s IS NULL OR duration_s >= 0),
  distance_m   integer      CHECK (distance_m IS NULL OR distance_m >= 0),
  occurred_at  timestamptz  NOT NULL,
  created_at   timestamptz  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS tracking_events_recent_idx ON public.tracking_events (occurred_at DESC);
CREATE INDEX IF NOT EXISTS tracking_events_user_idx ON public.tracking_events (user_id, occurred_at DESC);

-- ── Maintenance photos ──────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.maintenance_photos (
  id            uuid         PRIMARY KEY DEFAULT gen_random_uuid(),
  card_id       uuid         NOT NULL REFERENCES public.maintenance_cards (id) ON DELETE RESTRICT,
  uploaded_by   uuid         NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  storage_path  text         NOT NULL UNIQUE CHECK (char_length(storage_path) BETWEEN 10 AND 300),
  content_type  text         NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes    integer      NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  latitude      numeric(9,6) CHECK (latitude IS NULL OR latitude BETWEEN 16.0 AND 32.2),
  longitude     numeric(9,6) CHECK (longitude IS NULL OR longitude BETWEEN 34.4 AND 55.7),
  created_at    timestamptz  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS maintenance_photos_card_idx ON public.maintenance_photos (card_id, created_at DESC);

-- Private bucket; no storage.objects policies, so only the service role
-- (server, after a permission check) can read or write. Viewing uses
-- short-lived signed URLs.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('maintenance-photos', 'maintenance-photos', false, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

-- ── Retention (90 days) ─────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.purge_tracking_history(p_days integer DEFAULT 90)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  DELETE FROM public.location_reports WHERE recorded_at < now() - make_interval(days => greatest(p_days, 1));
  DELETE FROM public.tracking_events  WHERE occurred_at < now() - make_interval(days => greatest(p_days, 1));
$$;
REVOKE ALL ON FUNCTION public.purge_tracking_history(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.purge_tracking_history(integer) TO service_role;

-- ── Access: server only ─────────────────────────────────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tracking_state', 'tracking_events', 'maintenance_photos'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO service_role', t);
  END LOOP;
END;
$$;
-- Detection history and photo records are append-only for the app.
REVOKE UPDATE ON public.tracking_events FROM service_role;
REVOKE UPDATE, DELETE ON public.maintenance_photos FROM service_role;
GRANT USAGE, SELECT ON SEQUENCE public.tracking_events_id_seq TO service_role;

COMMIT;

-- Rollback (drops tracking history and photo records; Storage objects in the
-- bucket must be emptied from the dashboard before the bucket can be removed):
--   BEGIN;
--   DROP FUNCTION public.purge_tracking_history(integer);
--   DROP TABLE public.maintenance_photos, public.tracking_events, public.tracking_state;
--   DROP INDEX public.location_reports_recorded_idx, public.location_reports_user_time_unique, public.trips_one_open_per_driver;
--   ALTER TABLE public.location_reports DROP COLUMN heading_deg, DROP COLUMN speed_mps;
--   ALTER TABLE public.trips DROP CONSTRAINT trips_route_points_check,
--     DROP COLUMN destination_center_id, DROP COLUMN destination_branch_id,
--     DROP COLUMN destination_longitude, DROP COLUMN destination_latitude,
--     DROP COLUMN origin_longitude, DROP COLUMN origin_latitude;
--   ALTER TABLE public.maintenance_centers DROP CONSTRAINT maintenance_centers_geofence_check,
--     DROP COLUMN geofence_radius_m, DROP COLUMN longitude, DROP COLUMN latitude;
--   ALTER TABLE public.branches DROP CONSTRAINT branches_geofence_check,
--     DROP COLUMN geofence_radius_m, DROP COLUMN longitude, DROP COLUMN latitude;
--   DELETE FROM storage.buckets WHERE id = 'maintenance-photos';
--   COMMIT;
