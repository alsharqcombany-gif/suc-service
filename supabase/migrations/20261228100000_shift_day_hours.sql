-- Days of a shift with their own hours, such as Friday and Saturday (user request 2026-12-27).
--
--   work_shifts.day_hours, person_shifts.day_hours
--       {"5": ["14:00", "23:00"], "6": ["09:00", "12:00", "17:00", "23:00"]}
--       day (0 = Sunday) -> start and end, then those of an optional second period.
--       These hours replace the shift's usual ones on that day. A day that is not
--       listed keeps the usual hours; a listed day that is not a work day is ignored.
--   person_shift_periods()  the periods a person's shift has on one day of the week.
--
-- person_working() and person_next_shift() keep their signature and read the
-- periods day by day. A period past midnight belongs to the day it starts on.
--
-- Access model unchanged: service_role only; the app authorizes every call.
-- Requires 20261220210000. Apply BEFORE deploying the app version that uses it; the
-- version deployed before it keeps working and leaves the new column as it is.
-- EFFECT ON EXISTING DATA: none; two columns with an empty default. Safe to re-run.
-- Rollback: end of file.

BEGIN;

CREATE OR REPLACE FUNCTION public.shift_day_hours_valid(p_hours jsonb)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN jsonb_typeof(p_hours) IS DISTINCT FROM 'object' THEN false ELSE NOT EXISTS (
    SELECT 1 FROM jsonb_each(p_hours) AS e (day, hours)
    WHERE e.day !~ '^[0-6]$'
       OR CASE WHEN jsonb_typeof(e.hours) <> 'array' THEN true
               ELSE jsonb_array_length(e.hours) NOT IN (2, 4)
                 OR EXISTS (SELECT 1 FROM jsonb_array_elements(e.hours) AS c (clock)
                            WHERE jsonb_typeof(c.clock) <> 'string' OR (c.clock #>> '{}') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
                 OR e.hours -> 0 = e.hours -> 1
                 OR coalesce(e.hours -> 2 = e.hours -> 3, false) END) END;
$$;
REVOKE ALL ON FUNCTION public.shift_day_hours_valid(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.shift_day_hours_valid(jsonb) TO service_role;

ALTER TABLE public.work_shifts ADD COLUMN IF NOT EXISTS day_hours jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.work_shifts DROP CONSTRAINT IF EXISTS work_shifts_day_hours;
ALTER TABLE public.work_shifts ADD CONSTRAINT work_shifts_day_hours CHECK (public.shift_day_hours_valid(day_hours));
ALTER TABLE public.person_shifts ADD COLUMN IF NOT EXISTS day_hours jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.person_shifts DROP CONSTRAINT IF EXISTS person_shifts_day_hours;
ALTER TABLE public.person_shifts ADD CONSTRAINT person_shifts_day_hours CHECK (public.shift_day_hours_valid(day_hours));

-- The picked shift decides the person's days and hours (20261220210000), its special days included.
CREATE OR REPLACE FUNCTION public.person_shifts_copy()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  SELECT s.work_days, s.starts_at, s.ends_at, s.second_starts_at, s.second_ends_at, s.day_hours
    INTO NEW.work_days, NEW.starts_at, NEW.ends_at, NEW.second_starts_at, NEW.second_ends_at, NEW.day_hours
    FROM public.work_shifts s WHERE s.id = NEW.shift_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the shift does not exist' USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER work_shifts_apply
  AFTER UPDATE ON public.work_shifts
  FOR EACH ROW WHEN ((OLD.work_days, OLD.starts_at, OLD.ends_at, OLD.second_starts_at, OLD.second_ends_at, OLD.day_hours)
    IS DISTINCT FROM (NEW.work_days, NEW.starts_at, NEW.ends_at, NEW.second_starts_at, NEW.second_ends_at, NEW.day_hours))
  EXECUTE FUNCTION public.work_shifts_apply();

-- The periods of a person's shift on one day of the week (0 = Sunday); none on a day off.
CREATE OR REPLACE FUNCTION public.person_shift_periods(p_shift public.person_shifts, p_day integer)
RETURNS TABLE (starts time, ends time)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT v.starts, v.ends
  FROM (SELECT p_shift.day_hours -> p_day::text AS own) h
  CROSS JOIN LATERAL (VALUES
    (CASE WHEN h.own IS NULL THEN p_shift.starts_at ELSE (h.own ->> 0)::time END,
     CASE WHEN h.own IS NULL THEN p_shift.ends_at ELSE (h.own ->> 1)::time END),
    (CASE WHEN h.own IS NULL THEN p_shift.second_starts_at ELSE (h.own ->> 2)::time END,
     CASE WHEN h.own IS NULL THEN p_shift.second_ends_at ELSE (h.own ->> 3)::time END)) AS v (starts, ends)
  WHERE p_day::smallint = ANY (p_shift.work_days) AND v.starts IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.person_shift_periods(public.person_shifts, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.person_shift_periods(public.person_shifts, integer) TO service_role;

-- Whether the person's shift is under way: a period that started today, or yesterday and ends today.
CREATE OR REPLACE FUNCTION public.person_working(p_user uuid, p_now timestamptz DEFAULT now())
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.person_shifts s
    CROSS JOIN LATERAL (SELECT p_now AT TIME ZONE 'Asia/Riyadh' AS local) n
    CROSS JOIN (VALUES (0), (1)) AS b (back)
    CROSS JOIN LATERAL (SELECT n.local::date - b.back AS day) d
    CROSS JOIN LATERAL public.person_shift_periods(s, extract(dow FROM d.day)::integer) v
    WHERE s.user_id = p_user
      AND n.local >= d.day + v.starts
      AND n.local < d.day + v.ends + CASE WHEN v.ends < v.starts THEN interval '1 day' ELSE interval '0' END);
$$;

-- When the person's next shift begins; NULL without a schedule.
CREATE OR REPLACE FUNCTION public.person_next_shift(p_user uuid, p_now timestamptz DEFAULT now())
RETURNS timestamptz
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT min(c.at)
  FROM public.person_shifts s
  CROSS JOIN generate_series(0, 7) AS g (ahead)
  CROSS JOIN LATERAL (SELECT (p_now AT TIME ZONE 'Asia/Riyadh')::date + g.ahead AS day) d
  CROSS JOIN LATERAL public.person_shift_periods(s, extract(dow FROM d.day)::integer) v
  CROSS JOIN LATERAL (SELECT (d.day + v.starts) AT TIME ZONE 'Asia/Riyadh' AS at) c
  WHERE s.user_id = p_user AND c.at > p_now;
$$;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261228100000', 'shift_day_hours') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (the special days are lost; everybody works the usual hours on them):
--   BEGIN;
--   Run person_working(), person_next_shift() from 20261220150000 and person_shifts_copy(),
--   the work_shifts_apply trigger from 20261220210000 again, then:
--   DROP FUNCTION public.person_shift_periods(public.person_shifts, integer);
--   ALTER TABLE public.person_shifts DROP COLUMN day_hours;
--   ALTER TABLE public.work_shifts DROP COLUMN day_hours;
--   DROP FUNCTION public.shift_day_hours_valid(jsonb);
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261228100000';
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;
