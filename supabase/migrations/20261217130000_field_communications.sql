-- Communications for every role: Worker and Driver join.
--
-- Requested by the user on 2026-12-17: chat must work for all roles, not only
-- Admin, Follow-up Department, and Maintenance Supervisor. Worker and Driver
-- accounts may now call the communication functions and be contacted.
--
-- Reach follows the confirmed branch isolation (2026-12-15): Worker, Driver,
-- and Maintenance Supervisor see colleagues of their own branch only, never
-- another branch's; Admin, Follow-up Department, and Developer keep global
-- reach. So two field-staff accounts (supervisor, worker, driver) may talk
-- only when they share a (non-null) branch; any pair involving Admin,
-- Follow-up, or Developer is allowed as before. This replaces the earlier rule
-- that applied the branch check to supervisor ↔ supervisor only.
--
-- Only the two predicates change. Every function that reads or writes a
-- conversation (contacts, messages, send, mark_read) already calls them
-- through admin_communication_require_caller / _require_contact or in its
-- WHERE clause, so nothing else needs redefining. The tables stay server-only.
--
-- Safe to re-run. Requires 20261206090000, 20261206150000, 20261215090000.
-- Applied to suc-services on 2026-12-17 (user-approved) after a rolled-back dry run.
-- Rollback (restores the previous rules; existing worker/driver conversations
-- stay stored but become unreachable):
--   CREATE OR REPLACE FUNCTION public.admin_communication_role_allowed(p_role text)
--   RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
--     SELECT coalesce(p_role IN ('admin', 'followup', 'supervisor', 'developer'), false);
--   $$;
--   and re-run admin_communication_pair_allowed from 20261215090000.

BEGIN;

CREATE OR REPLACE FUNCTION public.admin_communication_role_allowed(p_role text)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(p_role IN ('admin', 'followup', 'supervisor', 'worker', 'driver', 'developer'), false);
$$;
REVOKE ALL ON FUNCTION public.admin_communication_role_allowed(text) FROM PUBLIC, anon, authenticated;

-- True when the two accounts may talk: always, unless both are field staff
-- (supervisor, worker, driver), who must then share a (non-null) branch.
CREATE OR REPLACE FUNCTION public.admin_communication_pair_allowed(p_caller uuid, p_contact uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN coalesce(a.raw_app_meta_data ->> 'role', '') IN ('supervisor', 'worker', 'driver')
     AND coalesce(b.raw_app_meta_data ->> 'role', '') IN ('supervisor', 'worker', 'driver')
      THEN public.account_branch_id(a.id) IS NOT NULL AND public.account_branch_id(a.id) = public.account_branch_id(b.id)
    ELSE true
  END
  FROM auth.users a, auth.users b
  WHERE a.id = p_caller AND b.id = p_contact;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_pair_allowed(uuid, uuid) FROM PUBLIC, anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
