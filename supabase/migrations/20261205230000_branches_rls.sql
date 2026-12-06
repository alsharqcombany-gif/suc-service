-- Branches page: role-based access through RLS (no service-role key).
--
-- The app now reads and writes branches with the signed-in user's session, so
-- Postgres enforces access itself, in addition to the app's `branches:manage`
-- permission check:
--   * Admin (and the protected Developer role) may read branches, create and
--     edit them, and activate/deactivate them. Rows are never deleted: other
--     tables reference branches, so `status = 'inactive'` replaces deletion.
--   * Admin/Developer may read and add maintenance centers, and read vehicles
--     and maintenance cards so `branch_operational_summary` (security_invoker)
--     returns the per-branch counts under the caller's own RLS.
--   * Any account with an approved role can list active branch names (id,
--     name only) through `branch_options()`, for first-login profile completion.
--   * `branch_supervisor_options()` lists Maintenance Supervisor accounts for
--     the branch form (Admin/Developer only); a trigger rejects any other user
--     as a branch supervisor.
--
-- The role is read from `app_metadata.role` in the JWT, which only the
-- service role can set. Note: the app additionally honors `developer` only for
-- the account named by the server-only DEVELOPER_EMAIL; Postgres cannot see
-- that setting, so here `developer` is trusted as issued by Auth.
--
-- Safe to re-run. Requires 20261205210000 and 20261205220000.
-- Applied to suc-services on 2026-12-05 through the SQL editor.
-- Rollback: see the end of this file.

BEGIN;

-- ── Role of the caller, from the verified JWT ───────────────────────────────
CREATE OR REPLACE FUNCTION public.request_app_role()
RETURNS text
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT nullif(auth.jwt() -> 'app_metadata' ->> 'role', '');
$$;
REVOKE ALL ON FUNCTION public.request_app_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_app_role() TO authenticated, service_role;

-- ── Deactivation instead of deletion ────────────────────────────────────────
ALTER TABLE public.branches DROP CONSTRAINT IF EXISTS branches_status_check;
ALTER TABLE public.branches
  ADD CONSTRAINT branches_status_check CHECK (status IN ('active', 'attention', 'inactive'));

-- ── Only Maintenance Supervisor accounts can supervise a branch ─────────────
CREATE OR REPLACE FUNCTION public.branches_check_supervisor()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.supervisor_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.supervisor_id IS DISTINCT FROM OLD.supervisor_id)
     AND NOT EXISTS (
       SELECT 1 FROM auth.users u
       WHERE u.id = NEW.supervisor_id AND u.raw_app_meta_data ->> 'role' = 'supervisor'
     ) THEN
    RAISE EXCEPTION 'branch supervisor must be a Maintenance Supervisor account' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.branches_check_supervisor() FROM PUBLIC, anon, authenticated;
CREATE OR REPLACE TRIGGER branches_check_supervisor
  BEFORE INSERT OR UPDATE OF supervisor_id ON public.branches
  FOR EACH ROW EXECUTE FUNCTION public.branches_check_supervisor();

-- ── Table privileges for signed-in users (rows still filtered by RLS) ───────
-- Column lists keep id and timestamps server-controlled. No DELETE anywhere.
GRANT SELECT ON public.branches TO authenticated;
GRANT INSERT (name, region, status, supervisor_id, maintenance_center_id) ON public.branches TO authenticated;
GRANT UPDATE (name, region, status, supervisor_id, maintenance_center_id) ON public.branches TO authenticated;
GRANT SELECT ON public.maintenance_centers TO authenticated;
GRANT INSERT (name) ON public.maintenance_centers TO authenticated;
GRANT SELECT ON public.vehicles, public.maintenance_cards TO authenticated;
GRANT SELECT ON public.branch_operational_summary TO authenticated;

-- ── Policies ────────────────────────────────────────────────────────────────
DROP POLICY IF EXISTS branches_admin_select ON public.branches;
CREATE POLICY branches_admin_select ON public.branches
  FOR SELECT TO authenticated
  USING ((SELECT public.request_app_role()) IN ('admin', 'developer'));

DROP POLICY IF EXISTS branches_admin_insert ON public.branches;
CREATE POLICY branches_admin_insert ON public.branches
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.request_app_role()) IN ('admin', 'developer'));

DROP POLICY IF EXISTS branches_admin_update ON public.branches;
CREATE POLICY branches_admin_update ON public.branches
  FOR UPDATE TO authenticated
  USING ((SELECT public.request_app_role()) IN ('admin', 'developer'))
  WITH CHECK ((SELECT public.request_app_role()) IN ('admin', 'developer'));

DROP POLICY IF EXISTS maintenance_centers_admin_select ON public.maintenance_centers;
CREATE POLICY maintenance_centers_admin_select ON public.maintenance_centers
  FOR SELECT TO authenticated
  USING ((SELECT public.request_app_role()) IN ('admin', 'developer'));

DROP POLICY IF EXISTS maintenance_centers_admin_insert ON public.maintenance_centers;
CREATE POLICY maintenance_centers_admin_insert ON public.maintenance_centers
  FOR INSERT TO authenticated
  WITH CHECK ((SELECT public.request_app_role()) IN ('admin', 'developer'));

DROP POLICY IF EXISTS vehicles_admin_select ON public.vehicles;
CREATE POLICY vehicles_admin_select ON public.vehicles
  FOR SELECT TO authenticated
  USING ((SELECT public.request_app_role()) IN ('admin', 'developer'));

DROP POLICY IF EXISTS maintenance_cards_admin_select ON public.maintenance_cards;
CREATE POLICY maintenance_cards_admin_select ON public.maintenance_cards
  FOR SELECT TO authenticated
  USING ((SELECT public.request_app_role()) IN ('admin', 'developer'));

-- ── Active branch choices for profile completion (any approved role) ────────
CREATE OR REPLACE FUNCTION public.branch_options()
RETURNS TABLE (id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT b.id, b.name
  FROM public.branches b
  WHERE b.status <> 'inactive'
    AND (SELECT public.request_app_role()) IN ('admin', 'followup', 'supervisor', 'worker', 'driver', 'developer')
  ORDER BY b.name;
$$;
REVOKE ALL ON FUNCTION public.branch_options() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.branch_options() TO authenticated;

-- ── Supervisor choices and names for the branch form (Admin/Developer) ──────
-- Returns every Maintenance Supervisor account (assignable = true) plus any
-- other account still named on a branch (assignable = false), so the page can
-- show its name. Exposes only id, display name, and username.
CREATE OR REPLACE FUNCTION public.branch_supervisor_options()
RETURNS TABLE (id uuid, full_name text, username text, assignable boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT u.id,
         nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
         nullif(u.raw_app_meta_data ->> 'username', ''),
         coalesce(u.raw_app_meta_data ->> 'role', '') = 'supervisor'
  FROM auth.users u
  WHERE (SELECT public.request_app_role()) IN ('admin', 'developer')
    AND (u.raw_app_meta_data ->> 'role' = 'supervisor'
         OR u.id IN (SELECT b.supervisor_id FROM public.branches b WHERE b.supervisor_id IS NOT NULL))
  ORDER BY 2 NULLS LAST, 3;
$$;
REVOKE ALL ON FUNCTION public.branch_supervisor_options() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.branch_supervisor_options() TO authenticated;

COMMIT;

-- Rollback (branches with status 'inactive' must be changed first):
--   BEGIN;
--   DROP FUNCTION public.branch_supervisor_options();
--   DROP FUNCTION public.branch_options();
--   DROP POLICY maintenance_cards_admin_select ON public.maintenance_cards;
--   DROP POLICY vehicles_admin_select ON public.vehicles;
--   DROP POLICY maintenance_centers_admin_insert ON public.maintenance_centers;
--   DROP POLICY maintenance_centers_admin_select ON public.maintenance_centers;
--   DROP POLICY branches_admin_update ON public.branches;
--   DROP POLICY branches_admin_insert ON public.branches;
--   DROP POLICY branches_admin_select ON public.branches;
--   REVOKE ALL ON public.branches, public.maintenance_centers, public.vehicles,
--     public.maintenance_cards, public.branch_operational_summary FROM authenticated;
--   DROP TRIGGER branches_check_supervisor ON public.branches;
--   DROP FUNCTION public.branches_check_supervisor();
--   ALTER TABLE public.branches DROP CONSTRAINT branches_status_check;
--   ALTER TABLE public.branches ADD CONSTRAINT branches_status_check CHECK (status IN ('active', 'attention'));
--   DROP FUNCTION public.request_app_role();
--   COMMIT;
