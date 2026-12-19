-- Car Wash belongs to every Sakaka branch (user decision 2026-12-19, later the same day).
--
-- The Car Wash account no longer picks a Sakaka branch at first sign-in: it serves them all
-- (the app stores one Sakaka branch as its `branch_id`, only as an anchor). Communications follow:
-- a Car Wash account and field staff (Supervisor, Worker, Driver, Car Wash) reach each other when
-- both are in Sakaka branches, not only in the same branch. Other field pairs keep the
-- same-branch rule of 20261217130000_field_communications.sql; office roles are unchanged.
--
-- Replaces public.admin_communication_pair_allowed from 20261219140000_car_wash_role.sql.
-- Non-destructive: one new helper function and one function body.

BEGIN;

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
  SELECT CASE
    WHEN coalesce(a.raw_app_meta_data ->> 'role', '') IN ('supervisor', 'worker', 'driver', 'carwash')
     AND coalesce(b.raw_app_meta_data ->> 'role', '') IN ('supervisor', 'worker', 'driver', 'carwash')
      THEN CASE
        WHEN 'carwash' IN (coalesce(a.raw_app_meta_data ->> 'role', ''), coalesce(b.raw_app_meta_data ->> 'role', ''))
          THEN public.branch_is_sakaka(public.account_branch_id(a.id)) AND public.branch_is_sakaka(public.account_branch_id(b.id))
        ELSE public.account_branch_id(a.id) IS NOT NULL AND public.account_branch_id(a.id) = public.account_branch_id(b.id)
      END
    ELSE true
  END
  FROM auth.users a, auth.users b
  WHERE a.id = p_caller AND b.id = p_contact;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_pair_allowed(uuid, uuid) FROM PUBLIC, anon, authenticated;

COMMIT;
