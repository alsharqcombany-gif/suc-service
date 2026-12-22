-- Follow-up ↔ Worker communications (user decision 2026-12-22).
--
-- The Follow-up Department and Workers of every branch may message each other. Nothing else changes:
-- Follow-up still does not reach Drivers (the Applications Department's) or Car Wash; Workers keep
-- their same-branch colleagues and Admin. Mirrors `communicationPairAllowed` in
-- src/features/communications/model.ts. Copied from 20261222150000_applications_department.sql with
-- one added line (marked below). No table or row changes.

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
    -- The Applications Department (2026-12-22): Drivers of every branch, Admin, and Follow-up; nobody else.
    WHEN ra = 'applications' THEN rb IN ('driver', 'admin', 'followup')
    WHEN rb = 'applications' THEN ra IN ('driver', 'admin', 'followup')
    -- A Worker, Driver, or Car Wash account is involved.
    WHEN ra IN ('worker', 'driver', 'carwash') OR rb IN ('worker', 'driver', 'carwash') THEN CASE
      WHEN 'admin' IN (ra, rb) THEN true
      -- Added 2026-12-22: Follow-up and Workers of every branch.
      WHEN 'followup' IN (ra, rb) AND 'worker' IN (ra, rb) THEN true
      WHEN ra = 'carwash' AND rb IN ('carwash', 'worker')
        THEN public.branch_is_sakaka(public.account_branch_id(a_id)) AND public.branch_is_sakaka(public.account_branch_id(b_id))
      WHEN rb = 'carwash' AND ra IN ('carwash', 'worker')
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

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback: re-run the admin_communication_pair_allowed definition (and its REVOKE) from
-- 20261222150000_applications_department.sql. Messages already exchanged stay; the pair is
-- simply refused again from then on.
