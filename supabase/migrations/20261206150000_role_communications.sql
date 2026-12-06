-- Communications for Follow-up Department and Maintenance Supervisor.
--
-- Requested by the user on 2026-12-06: communications must work for the
-- Follow-up Department and Maintenance Supervisor, not only Admin. The
-- caller check now accepts admin, followup, supervisor, and developer (the
-- same roles that may be contacted). Everything else is unchanged from
-- 20261206090000_admin_communications.sql: Worker and Driver are never
-- callers or contacts, each caller only reads and writes their own direct
-- conversations, and the tables stay server-only.
--
-- Safe to re-run. Requires 20261206090000.
-- Rollback: re-run the admin_communication_require_caller definition from
-- 20261206090000 (admin and developer only).

BEGIN;

-- Raises 42501 unless the caller may use Communications.
CREATE OR REPLACE FUNCTION public.admin_communication_require_caller()
RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_caller uuid := auth.uid();
BEGIN
  IF v_caller IS NULL OR NOT public.admin_communication_role_allowed((SELECT public.request_app_role())) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN v_caller;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_require_caller() FROM PUBLIC, anon, authenticated;

COMMIT;
