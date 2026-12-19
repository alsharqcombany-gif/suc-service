-- Developer chat is for Admins only (user decision 2026-12-19).
--
-- The Developer account reaches Admin accounts and no other role. The rule is
-- symmetric, so Follow-up and Maintenance Supervisor no longer see the Developer
-- in Communications either (Worker, Driver, and Car Wash already did not).
-- Everything else is unchanged from 20261219200000_field_reach_restricted.sql.
--
-- Every conversation function (contacts, messages, send, send_attachment,
-- mark_read) already calls this function, so nothing else changes.
-- Non-destructive: earlier Developer conversations with other roles stay stored
-- but become unreachable.
-- Rollback: re-run the function body from 20261219200000_field_reach_restricted.sql.

BEGIN;

CREATE OR REPLACE FUNCTION public.admin_communication_pair_allowed(p_caller uuid, p_contact uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH pair AS (
    SELECT a.id AS a_id, b.id AS b_id,
           coalesce(a.raw_app_meta_data ->> 'role', '') AS ra,
           coalesce(b.raw_app_meta_data ->> 'role', '') AS rb
    FROM auth.users a, auth.users b
    WHERE a.id = p_caller AND b.id = p_contact
  )
  SELECT CASE
    -- The Developer talks with Admins only.
    WHEN 'developer' IN (ra, rb) THEN 'admin' IN (ra, rb)
    -- A Worker, Driver, or Car Wash account is involved.
    WHEN ra IN ('worker', 'driver', 'carwash') OR rb IN ('worker', 'driver', 'carwash') THEN CASE
      WHEN 'admin' IN (ra, rb) THEN true
      WHEN ra = 'carwash' AND rb = 'carwash'
        THEN public.branch_is_sakaka(public.account_branch_id(a_id)) AND public.branch_is_sakaka(public.account_branch_id(b_id))
      WHEN 'carwash' IN (ra, rb) THEN false
      WHEN ra IN ('worker', 'driver', 'supervisor') AND rb IN ('worker', 'driver', 'supervisor')
        THEN public.account_branch_id(a_id) IS NOT NULL AND public.account_branch_id(a_id) = public.account_branch_id(b_id)
      ELSE false
    END
    WHEN ra = 'supervisor' AND rb = 'supervisor'
      THEN public.account_branch_id(a_id) IS NOT NULL AND public.account_branch_id(a_id) = public.account_branch_id(b_id)
    ELSE true
  END
  FROM pair;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_pair_allowed(uuid, uuid) FROM PUBLIC, anon, authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
