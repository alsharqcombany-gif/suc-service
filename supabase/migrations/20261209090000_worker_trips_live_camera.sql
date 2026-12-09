-- Worker trips: live camera publishing.
--
-- Requested by the user on 2026-12-09: a Worker may take a trip (for example
-- driving a vehicle to pick up a client), with the same concept as the
-- Maintenance Supervisor: location tracking while the page is open and the
-- near-live camera during an open trip. The app grants Worker `trips:own` and
-- `tracking:report`; trips and tracking tables are server-only and need no
-- change. This migration only lets a Worker publish frames on their own
-- live-camera topic while they have an open trip (same rule as Supervisor).
-- Who may watch is unchanged (Admin, Follow-up, Developer).
--
-- Safe to re-run. Requires 20261206290000 (live camera).
-- Rollback: re-create the function with IN ('supervisor', 'developer')
-- (the body in 20261206290000_live_camera.sql).

BEGIN;

CREATE OR REPLACE FUNCTION public.live_camera_can_publish(p_topic text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL
    AND p_topic = 'live-camera:' || auth.uid()::text
    AND (SELECT public.request_app_role()) IN ('supervisor', 'worker', 'developer')
    AND EXISTS (
      SELECT 1 FROM public.trips t
      WHERE t.driver_id = auth.uid() AND t.ended_at IS NULL
    );
$$;
REVOKE ALL ON FUNCTION public.live_camera_can_publish(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.live_camera_can_publish(text) TO authenticated;

COMMIT;
