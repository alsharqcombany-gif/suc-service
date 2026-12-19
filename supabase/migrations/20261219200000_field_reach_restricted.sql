-- Field staff reach only their own circle (user decision 2026-12-19).
--
-- Worker and Driver: colleagues of their own branch (Worker, Driver, and the
-- branch's Maintenance Supervisor) and Admin. No Follow-up, no Developer.
-- Car Wash: every Car Wash account in the Sakaka branches, and Admin. No other role.
-- The rule is symmetric (it decides whether two accounts may talk), so Follow-up
-- and Developer no longer reach Workers, Drivers, or Car Wash either, and a
-- Maintenance Supervisor no longer reaches Car Wash.
-- Unchanged: Supervisor ↔ Supervisor same branch only; Supervisor, Admin,
-- Follow-up, and Developer reach each other.
--
-- Replaces public.admin_communication_pair_allowed from
-- 20261219160000_car_wash_all_sakaka.sql. Every conversation function (contacts,
-- messages, send, send_attachment, mark_read) already calls it, so nothing else
-- changes. Non-destructive: conversations that fall outside the new reach stay
-- stored but become unreachable.
-- Rollback: re-run the function body from 20261219160000_car_wash_all_sakaka.sql.

BEGIN;

-- Same helper as 20261219160000_car_wash_all_sakaka.sql (repeated so this
-- migration stands alone: that one was not applied to suc-services when this
-- was written, and this one supersedes its pair rule).
-- Whether a branch is a Sakaka branch: mirror of `isSakakaBranchName` (src/lib/roles.ts).
CREATE OR REPLACE FUNCTION public.branch_is_sakaka(p_branch uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((
    SELECT strpos(b.name, 'سكاكا') > 0 OR b.name ILIKE '%sakaka%'
    FROM public.branches b
    WHERE b.id = p_branch
  ), false);
$$;
REVOKE ALL ON FUNCTION public.branch_is_sakaka(uuid) FROM PUBLIC, anon, authenticated;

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
