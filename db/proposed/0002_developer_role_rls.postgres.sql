-- PROPOSED Supabase SQL — not applied anywhere and not verified against a live project.
-- Prepares Row Level Security for the protected Developer role. Review, then run
-- it in the Supabase SQL editor (or move it into the migration tool) once tables
-- that need these policies exist. It creates no business tables.
--
-- Role source: the same server-controlled value the app uses,
--   auth.jwt() -> 'app_metadata' ->> 'role'
-- app_metadata can only be written with the secret / service-role key, never by
-- the signed-in user. Like the app (src/features/auth/permissions.ts →
-- resolveEffectiveRole), the database honors Developer only for ONE designated
-- account, identified here by its auth user id (more stable than an email).

BEGIN;

-- 1. Designated Developer account -------------------------------------------
-- After `npm run create-developer`, set the printed user id (run as the
-- postgres owner; not settable by API clients):
--   ALTER DATABASE postgres SET app.developer_user_id = '<developer auth user id>';
-- Until it is set, is_developer() returns false everywhere (fail closed).

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA private TO authenticated;

-- The effective role from the verified JWT; null when absent.
CREATE OR REPLACE FUNCTION private.app_role() RETURNS text
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT lower(nullif(auth.jwt() -> 'app_metadata' ->> 'role', ''));
$$;

-- True only for the single designated Developer account.
CREATE OR REPLACE FUNCTION private.is_developer() RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT coalesce(
    private.app_role() = 'developer'
    AND (SELECT auth.uid())::text = nullif(current_setting('app.developer_user_id', true), ''),
    false
  );
$$;

CREATE OR REPLACE FUNCTION private.is_admin() RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $$
  SELECT coalesce(private.app_role() = 'admin', false);
$$;

REVOKE ALL ON FUNCTION private.app_role(), private.is_developer(), private.is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.app_role(), private.is_developer(), private.is_admin() TO authenticated;

-- 2. Audit log (db/proposed/0001_audit_events.postgres.sql) ------------------
-- Admin and Developer may read; nobody writes through the API: the server
-- inserts with the service role, and triggers already reject UPDATE/DELETE.
-- Apply after 0001 (audit_events must exist).

ALTER TABLE audit_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_events FORCE ROW LEVEL SECURITY;

CREATE POLICY audit_events_read_admin_developer ON audit_events
  FOR SELECT TO authenticated
  USING ((SELECT private.is_admin()) OR (SELECT private.is_developer()));
-- No INSERT/UPDATE/DELETE policies: denied for anon and authenticated.

-- 3. Uniqueness guard (optional, verify first) -------------------------------
-- At most one auth user may carry the Developer role. Supabase restricts DDL on
-- the auth schema for some projects; if this statement is refused, rely on the
-- provisioning script check, the unique email, and is_developer()'s id binding.
-- CREATE UNIQUE INDEX IF NOT EXISTS one_developer_account
--   ON auth.users ((lower(raw_app_meta_data ->> 'role')))
--   WHERE lower(raw_app_meta_data ->> 'role') = 'developer';

COMMIT;

-- 4. Template for future tables ----------------------------------------------
-- When a table is added (only after its business rules are confirmed), give
-- Developer read access across all departments alongside the role's own policy:
--
--   ALTER TABLE <table> ENABLE ROW LEVEL SECURITY;
--   CREATE POLICY <table>_developer_read ON <table>
--     FOR SELECT TO authenticated USING ((SELECT private.is_developer()));
--
-- Write access for Developer (troubleshooting fixes) should go through audited
-- server actions using the service role, not broad RLS write policies.
