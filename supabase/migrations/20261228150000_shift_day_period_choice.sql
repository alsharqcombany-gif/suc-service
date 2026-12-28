-- Friday and Saturday with two periods: each person works one of them (user request 2026-12-28).
--
--   person_shifts.day_period
--       1 or 2: the period this person works on the days with hours of their own
--       (day_hours, 20261228100000) that have two; the same one on every such day.
--       NULL: not chosen yet, or nothing to choose. Until they choose, both periods
--       count, as before this migration, so nobody stops receiving tasks.
--
-- The shift's usual hours are unchanged: their second period is worked by everybody.
--
-- Access model unchanged: service_role only; the app authorizes every call.
-- Requires 20261228100000. Apply BEFORE deploying the app version that uses it; the
-- version deployed before it keeps working.
-- EFFECT ON EXISTING DATA: none; one nullable column. Safe to re-run.
-- Rollback: end of file.

BEGIN;

ALTER TABLE public.person_shifts ADD COLUMN IF NOT EXISTS day_period smallint;
ALTER TABLE public.person_shifts DROP CONSTRAINT IF EXISTS person_shifts_day_period;
ALTER TABLE public.person_shifts ADD CONSTRAINT person_shifts_day_period CHECK (day_period IN (1, 2));

-- The periods of a person's shift on one day of the week (0 = Sunday); none on a day off.
-- Of a special day's two periods, only the one the person chose.
CREATE OR REPLACE FUNCTION public.person_shift_periods(p_shift public.person_shifts, p_day integer)
RETURNS TABLE (starts time, ends time)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT v.starts, v.ends
  FROM (SELECT p_shift.day_hours -> p_day::text AS own) h
  CROSS JOIN LATERAL (VALUES
    (1, CASE WHEN h.own IS NULL THEN p_shift.starts_at ELSE (h.own ->> 0)::time END,
        CASE WHEN h.own IS NULL THEN p_shift.ends_at ELSE (h.own ->> 1)::time END),
    (2, CASE WHEN h.own IS NULL THEN p_shift.second_starts_at ELSE (h.own ->> 2)::time END,
        CASE WHEN h.own IS NULL THEN p_shift.second_ends_at ELSE (h.own ->> 3)::time END)) AS v (period, starts, ends)
  WHERE p_day::smallint = ANY (p_shift.work_days) AND v.starts IS NOT NULL
    AND (h.own IS NULL OR jsonb_array_length(h.own) = 2 OR p_shift.day_period IS NULL OR v.period = p_shift.day_period);
$$;
REVOKE ALL ON FUNCTION public.person_shift_periods(public.person_shifts, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.person_shift_periods(public.person_shifts, integer) TO service_role;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261228150000', 'shift_day_period_choice') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (the choices are lost; both periods count for everybody again):
--   BEGIN;
--   Run person_shift_periods() from 20261228100000 again, then:
--   ALTER TABLE public.person_shifts DROP COLUMN day_period;
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261228150000';
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;
