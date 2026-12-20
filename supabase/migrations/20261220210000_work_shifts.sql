-- Work shifts the Admin defines on their profile and every employee picks from
-- (user request 2026-12-20). Replaces assigning a schedule person by person on
-- the branch page.
--
--   work_shifts             the shifts: four names, days and hours (Asia/Riyadh).
--   person_shifts.shift_id  the shift the person picked. The person's days and
--                           hours are always copied from it by the database, so
--                           person_working(), person_next_shift() and everything
--                           built on them stay unchanged. NULL = a schedule the
--                           Admin assigned before this migration; kept as it is.
--
-- A changed shift applies at once to everybody on it. A shift somebody is on
-- cannot be deleted.
--
-- Access model unchanged: RLS forced, no policies, service_role only; the app
-- authorizes every call. Requires 20261209140000 (worker_task_type_names_valid)
-- and 20261220150000 (person_shifts). Apply BEFORE deploying the app version that uses it.
-- EFFECT ON EXISTING DATA: none; one nullable column is added. Safe to re-run.
-- Rollback: end of file.

BEGIN;

CREATE TABLE IF NOT EXISTS public.work_shifts (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  names             jsonb       NOT NULL,
  work_days         smallint[]  NOT NULL,
  starts_at         time        NOT NULL,
  ends_at           time        NOT NULL,
  second_starts_at  time,
  second_ends_at    time,
  created_by        uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_by        uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT work_shifts_names CHECK (public.worker_task_type_names_valid(names)),
  CONSTRAINT work_shifts_days CHECK (cardinality(work_days) BETWEEN 1 AND 7 AND array_position(work_days, NULL) IS NULL AND work_days <@ ARRAY[0,1,2,3,4,5,6]::smallint[]),
  CONSTRAINT work_shifts_hours CHECK (starts_at <> ends_at AND (second_starts_at IS NULL) = (second_ends_at IS NULL) AND (second_starts_at IS NULL OR second_starts_at <> second_ends_at))
);
ALTER TABLE public.work_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.work_shifts FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.work_shifts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.work_shifts TO service_role;

ALTER TABLE public.person_shifts ADD COLUMN IF NOT EXISTS shift_id uuid REFERENCES public.work_shifts (id) ON DELETE RESTRICT;
CREATE INDEX IF NOT EXISTS person_shifts_shift_idx ON public.person_shifts (shift_id) WHERE shift_id IS NOT NULL;

-- The picked shift decides the person's days and hours, whatever the caller sent.
-- FOR SHARE: a change of the shift at the same moment is never missed.
CREATE OR REPLACE FUNCTION public.person_shifts_copy()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  SELECT s.work_days, s.starts_at, s.ends_at, s.second_starts_at, s.second_ends_at
    INTO NEW.work_days, NEW.starts_at, NEW.ends_at, NEW.second_starts_at, NEW.second_ends_at
    FROM public.work_shifts s WHERE s.id = NEW.shift_id FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the shift does not exist' USING ERRCODE = 'foreign_key_violation';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.person_shifts_copy() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER person_shifts_copy
  BEFORE INSERT OR UPDATE ON public.person_shifts
  FOR EACH ROW WHEN (NEW.shift_id IS NOT NULL) EXECUTE FUNCTION public.person_shifts_copy();

-- A changed shift reaches everybody on it (the trigger above copies the new hours).
CREATE OR REPLACE FUNCTION public.work_shifts_apply()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.person_shifts SET updated_by = NEW.updated_by, updated_at = now() WHERE shift_id = NEW.id;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.work_shifts_apply() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER work_shifts_apply
  AFTER UPDATE ON public.work_shifts
  FOR EACH ROW WHEN ((OLD.work_days, OLD.starts_at, OLD.ends_at, OLD.second_starts_at, OLD.second_ends_at)
    IS DISTINCT FROM (NEW.work_days, NEW.starts_at, NEW.ends_at, NEW.second_starts_at, NEW.second_ends_at))
  EXECUTE FUNCTION public.work_shifts_apply();

COMMIT;

-- Rollback (the shift list is lost; everybody keeps their current days and hours):
--   BEGIN;
--   DROP TRIGGER person_shifts_copy ON public.person_shifts; DROP TRIGGER work_shifts_apply ON public.work_shifts;
--   DROP FUNCTION public.person_shifts_copy(), public.work_shifts_apply();
--   ALTER TABLE public.person_shifts DROP COLUMN shift_id;
--   DROP TABLE public.work_shifts;
--   COMMIT;
