-- Car Washes (المغسلة), Worker-managed (user request 2026-12-15).
--
-- A branch's car washes, recorded and managed by Workers of that branch only
-- (Developer explicitly excluded, user decision 2026-12-15). Modelled on the
-- workshops directory but independent of it: no link to maintenance cards or
-- workshops.
--
--   * Each row belongs to one branch (the creator's server-held branch, set by
--     the server) and records its creator.
--   * Rows are never deleted: a car wash is deactivated instead, so history and
--     references stay intact (no DELETE grant).
--   * Server-only table: RLS forced with no policies; only service_role can
--     SELECT / INSERT / UPDATE. The app authorizes `carwashes:manage` and scopes
--     every query to the caller's branch; edits are limited to the creator.
--   * One name per branch (case-insensitive), so the same car wash is not
--     recorded twice.
--
-- Additive only (new table, index, trigger). Safe to re-run.
-- Rollback (deletes every recorded car wash): DROP TABLE public.car_washes;
--   DROP FUNCTION public.car_washes_touch();

BEGIN;

CREATE TABLE IF NOT EXISTS public.car_washes (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id     uuid        NOT NULL REFERENCES public.branches (id) ON DELETE RESTRICT,
  name          text        NOT NULL CHECK (char_length(name) BETWEEN 2 AND 150 AND name = btrim(name)),
  address       text        CHECK (address IS NULL OR char_length(address) BETWEEN 1 AND 200),
  contact_name  text        CHECK (contact_name IS NULL OR char_length(contact_name) BETWEEN 1 AND 100),
  contact_phone text        CHECK (contact_phone IS NULL OR contact_phone ~ '^\+?[0-9 ()-]{6,20}$'),
  notes         text        CHECK (notes IS NULL OR char_length(notes) BETWEEN 1 AND 2000),
  status        text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_by    uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS car_washes_branch_name_key ON public.car_washes (branch_id, lower(name));
CREATE INDEX IF NOT EXISTS car_washes_created_by_idx ON public.car_washes (created_by);

-- updated_at moves on every change (optimistic concurrency in the app); branch and creator never change.
CREATE OR REPLACE FUNCTION public.car_washes_touch()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.branch_id IS DISTINCT FROM OLD.branch_id OR NEW.created_by IS DISTINCT FROM OLD.created_by OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'car wash branch and creator cannot change' USING ERRCODE = '23514';
  END IF;
  NEW.updated_at := clock_timestamp();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS car_washes_touch ON public.car_washes;
CREATE TRIGGER car_washes_touch BEFORE UPDATE ON public.car_washes
  FOR EACH ROW EXECUTE FUNCTION public.car_washes_touch();

ALTER TABLE public.car_washes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.car_washes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.car_washes FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON public.car_washes TO service_role;
REVOKE ALL ON FUNCTION public.car_washes_touch() FROM PUBLIC, anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
