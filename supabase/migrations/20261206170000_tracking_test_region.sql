-- Allow Egypt as a temporary test region for field tracking.
--
-- Decision (user, 2026-12-06): keep the Saudi-only scope, but also accept
-- locations inside Egypt so tracking can be tested from there. Until now the
-- longitude CHECKs (34.4–55.7 E) rejected every Egyptian point, so Admin
-- Trips showed a Supervisor as active with no location.
--
-- Both regions are defined once, in public.tracking_point_allowed(), which
-- must match SERVICE_REGIONS in src/features/tracking/config.ts. Every
-- coordinate CHECK below calls it. The existing latitude CHECKs (16.0–32.2)
-- already cover Egypt (22.0–31.7) and are kept.
--
-- Safe to re-run. Requires 20261205220000 and 20261206130000.
-- To end testing: delete any Egyptian rows, then remove the Egypt line from
-- the function and from config.ts, and re-run this file so the constraints
-- are re-validated (CREATE OR REPLACE alone does not re-check existing rows).

BEGIN;

CREATE OR REPLACE FUNCTION public.tracking_point_allowed(p_lat numeric, p_lng numeric)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(
       (p_lat BETWEEN 16.0 AND 32.2 AND p_lng BETWEEN 34.4 AND 55.7)  -- Saudi Arabia
    OR (p_lat BETWEEN 22.0 AND 31.7 AND p_lng BETWEEN 24.7 AND 36.9), -- Egypt (testing only)
    false);
$$;

-- Geofences: all three values set, or none.
ALTER TABLE public.branches DROP CONSTRAINT IF EXISTS branches_geofence_check;
ALTER TABLE public.branches ADD CONSTRAINT branches_geofence_check CHECK (
  num_nulls(latitude, longitude, geofence_radius_m) IN (0, 3)
  AND (latitude IS NULL OR (public.tracking_point_allowed(latitude, longitude) AND geofence_radius_m BETWEEN 50 AND 5000))
);
ALTER TABLE public.maintenance_centers DROP CONSTRAINT IF EXISTS maintenance_centers_geofence_check;
ALTER TABLE public.maintenance_centers ADD CONSTRAINT maintenance_centers_geofence_check CHECK (
  num_nulls(latitude, longitude, geofence_radius_m) IN (0, 3)
  AND (latitude IS NULL OR (public.tracking_point_allowed(latitude, longitude) AND geofence_radius_m BETWEEN 50 AND 5000))
);

-- Trip route points.
ALTER TABLE public.trips DROP CONSTRAINT IF EXISTS trips_route_points_check;
ALTER TABLE public.trips ADD CONSTRAINT trips_route_points_check CHECK (
  (origin_latitude IS NULL) = (origin_longitude IS NULL)
  AND (destination_latitude IS NULL) = (destination_longitude IS NULL)
  AND (origin_latitude IS NULL OR public.tracking_point_allowed(origin_latitude, origin_longitude))
  AND (destination_latitude IS NULL OR public.tracking_point_allowed(destination_latitude, destination_longitude))
  AND NOT (destination_branch_id IS NOT NULL AND destination_center_id IS NOT NULL)
);

-- GPS points (both coordinates are NOT NULL here).
ALTER TABLE public.location_reports DROP CONSTRAINT IF EXISTS location_reports_longitude_check;
ALTER TABLE public.location_reports DROP CONSTRAINT IF EXISTS location_reports_region_check;
ALTER TABLE public.location_reports ADD CONSTRAINT location_reports_region_check CHECK (public.tracking_point_allowed(latitude, longitude));

-- Optional coordinates: when set, inside an allowed region.
ALTER TABLE public.tracking_state DROP CONSTRAINT IF EXISTS tracking_state_last_longitude_check;
ALTER TABLE public.tracking_state DROP CONSTRAINT IF EXISTS tracking_state_region_check;
ALTER TABLE public.tracking_state ADD CONSTRAINT tracking_state_region_check CHECK (
  last_longitude IS NULL OR public.tracking_point_allowed(last_latitude, last_longitude));

ALTER TABLE public.tracking_events DROP CONSTRAINT IF EXISTS tracking_events_longitude_check;
ALTER TABLE public.tracking_events DROP CONSTRAINT IF EXISTS tracking_events_region_check;
ALTER TABLE public.tracking_events ADD CONSTRAINT tracking_events_region_check CHECK (
  longitude IS NULL OR public.tracking_point_allowed(latitude, longitude));

ALTER TABLE public.maintenance_photos DROP CONSTRAINT IF EXISTS maintenance_photos_longitude_check;
ALTER TABLE public.maintenance_photos DROP CONSTRAINT IF EXISTS maintenance_photos_region_check;
ALTER TABLE public.maintenance_photos ADD CONSTRAINT maintenance_photos_region_check CHECK (
  longitude IS NULL OR public.tracking_point_allowed(latitude, longitude));

COMMIT;

-- Rollback (Saudi-only again; fails if Egyptian rows exist — delete them first):
--   re-run the CHECK definitions from 20261206130000 / 20261205220000 and
--   DROP FUNCTION public.tracking_point_allowed(numeric, numeric);
