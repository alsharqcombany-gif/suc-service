-- Let the Car Wash and Workers in Sakaka communicate with each other.
-- Existing role, branch, Developer, Admin, Driver, and Supervisor reach is unchanged.
-- Conversations stay stored; this only changes which contacts can see and use them.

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

COMMIT;

NOTIFY pgrst, 'reload schema';

-- Rollback: re-run the function body from 20261219230000_developer_chat_admin_only.sql.
