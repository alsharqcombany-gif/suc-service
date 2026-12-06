-- Branches: the branch catalog and the first 11 SUC branches.
--
-- Columns follow the Admin branches page (name, region, status). Region and
-- status values are the ones the UI already offers (`BranchRegion`,
-- `BranchStatus` in src/data/branch-directory.ts). Supervisor and maintenance
-- center are added by the next migration, which creates the tables they reference.
--
-- Safe to re-run: the table is created only if missing and each branch is
-- inserted only if no branch with the same (trimmed, case-insensitive) name
-- exists, so existing rows are never changed or duplicated.
-- Applied to the suc-services project on 2026-12-05 through the SQL editor.
-- Rollback: see the end of this file.
--
-- Access model (same as registration_requests): RLS on with no policies and no
-- privileges for anon/authenticated; only the server (service role, after a
-- permission check in the app) reads or changes branches.

BEGIN;

-- Shared trigger function keeping `updated_at` current.
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.branches (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text        NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 2 AND 100),
  region      text        NOT NULL CHECK (region IN ('north', 'riyadh', 'jawf', 'east', 'makkah')),
  status      text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'attention')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- One branch per name, ignoring case and surrounding spaces (matches the UI duplicate check).
CREATE UNIQUE INDEX IF NOT EXISTS branches_name_key ON public.branches (lower(name));

CREATE OR REPLACE TRIGGER branches_set_updated_at
  BEFORE UPDATE ON public.branches
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.branches ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.branches FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.branches FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.branches TO service_role;

-- Regions follow the Saudi administrative region of each city:
-- Arar, Rafha, Turaif → Northern Borders; Sakaka, Al-Qurayyat → Al-Jawf;
-- Dammam → Eastern Province; Jeddah → Makkah.
INSERT INTO public.branches (name, region)
VALUES
  ('عرعر المساعدية',     'north'),
  ('عرعر الخمسين',       'north'),
  ('الرياض — حي الفلاح', 'riyadh'),
  ('الرياض — حي اليرموك', 'riyadh'),
  ('سكاكا التخصصي',      'jawf'),
  ('سكاكا المخطط',       'jawf'),
  ('رفحاء',              'north'),
  ('طريف',               'north'),
  ('الدمام',             'east'),
  ('القريات',            'jawf'),
  ('جدة البغدادية',      'makkah')
ON CONFLICT ((lower(name))) DO NOTHING;

COMMIT;

-- Rollback (removes the table and every branch in it; run only before other
-- tables reference branches, or roll those back first):
--   BEGIN;
--   DROP TABLE public.branches;
--   DROP FUNCTION public.set_updated_at();  -- only if no other table uses it
--   COMMIT;
