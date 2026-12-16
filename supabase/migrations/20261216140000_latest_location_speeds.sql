-- Latest reported speed per person (live tracking and trips pages), 2026-12-16.
--
-- Before: both pages read every location report of the last 10 minutes (one every 30 s per
-- tracked person) and kept the newest per person in the app. PostgREST returns at most 1000 rows
-- per request, so from ~50 people on the road the newest rows of some people were silently cut.
-- This returns exactly one row per person (DISTINCT ON, served by the (user_id, recorded_at) index).
--
-- Also drops location_reports_user_idx (user_id, recorded_at DESC): it duplicates the unique index
-- location_reports_user_time_unique (user_id, recorded_at), which serves the same lookups scanned
-- backwards, and every GPS insert paid for both. No data changes. Undo:
--   CREATE INDEX location_reports_user_idx ON public.location_reports (user_id, recorded_at DESC);

CREATE OR REPLACE FUNCTION public.latest_location_speeds(p_since timestamptz, p_user_ids uuid[] DEFAULT NULL)
RETURNS TABLE (user_id uuid, speed_mps numeric, recorded_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT DISTINCT ON (r.user_id) r.user_id, r.speed_mps, r.recorded_at
  FROM public.location_reports r
  WHERE r.recorded_at >= p_since
    AND (p_user_ids IS NULL OR r.user_id = ANY (p_user_ids))
  ORDER BY r.user_id, r.recorded_at DESC;
$$;
REVOKE ALL ON FUNCTION public.latest_location_speeds(timestamptz, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.latest_location_speeds(timestamptz, uuid[]) TO service_role;

DROP INDEX IF EXISTS public.location_reports_user_idx;
