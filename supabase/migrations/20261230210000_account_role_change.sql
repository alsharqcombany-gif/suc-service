-- The Admin changes a person's role (user request 2026-12-30), from "Edit" on the branch team member's profile.
--
--   * Only an active Admin; never their own account, an Admin or the Developer. The roles are the ones the Admin gives when
--     approving an account request (never Admin or Developer).
--   * Refused while the account is suspended or awaiting deletion, supervises a branch or vehicles, has an open task or a
--     trip, or its bank account balance is not zero (the same responsibilities deletion waits for, 20261223120000).
--   * The branch goes with the role: Supervisor, Worker and Driver have one active branch; Car Wash is anchored to a
--     Sakaka branch; the office departments have none.
--   * Role, branch, saved profile, history and sign-out are one transaction. The person signs in again: a session keeps
--     the role it was opened with.
--   * request_app_role() no longer answers for a token that still names an earlier role (a token outlives its session by
--     up to an hour), so row rules and database functions refuse it at once.
--
-- History: account_status_events, action 'role_changed', with the two roles. Past tasks, trips and ratings are untouched.
-- EFFECT ON EXISTING DATA: none. Works with the app version before this one. Apply BEFORE deploying the app version that
-- offers the role. Safe to re-run. Rollback: end of file.

BEGIN;

ALTER TABLE public.account_status_events
  ADD COLUMN IF NOT EXISTS role_from text,
  ADD COLUMN IF NOT EXISTS role_to   text;
ALTER TABLE public.account_status_events DROP CONSTRAINT IF EXISTS account_status_events_action_check;
ALTER TABLE public.account_status_events ADD CONSTRAINT account_status_events_action_check
  CHECK (action IN ('suspended', 'deletion_scheduled', 'restored', 'purged', 'role_changed'));

-- As in 20261223120000, and only while the account still holds the role the token names (lookup by primary key).
CREATE OR REPLACE FUNCTION public.request_app_role()
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT nullif(auth.jwt() -> 'app_metadata' ->> 'role', '')
  WHERE NOT EXISTS (SELECT 1 FROM public.account_status s WHERE s.user_id = auth.uid())
    AND EXISTS (SELECT 1 FROM auth.users u
                WHERE u.id = auth.uid() AND u.raw_app_meta_data ->> 'role' = auth.jwt() -> 'app_metadata' ->> 'role');
$$;
REVOKE ALL ON FUNCTION public.request_app_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_app_role() TO authenticated, service_role;

-- p_branch: the branch of a Supervisor, Worker or Driver; ignored for the other roles.
-- p_all_sakaka: the words a Car Wash profile shows as its branch. Returns the branch the account now holds.
CREATE OR REPLACE FUNCTION public.account_set_role(p_user uuid, p_admin uuid, p_role text, p_branch uuid, p_all_sakaka text)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  c_roles CONSTANT text[] := ARRAY['followup', 'supervisor', 'worker', 'driver', 'carwash', 'applications'];
  v_from text;
  v_held uuid;
  v_open jsonb;
  v_branch uuid;
  v_name text;
BEGIN
  PERFORM public.account_require_admin(p_admin);
  PERFORM pg_advisory_xact_lock(hashtext('suc-account'), hashtext(p_user::text));
  v_from := public.account_require_target(p_user, p_admin);
  IF v_from IS NULL OR NOT (v_from = ANY (c_roles)) OR p_role IS NULL OR NOT (p_role = ANY (c_roles)) OR p_role = v_from THEN
    RAISE EXCEPTION 'suc:account_invalidRole' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.account_status s WHERE s.user_id = p_user) THEN
    RAISE EXCEPTION 'suc:account_alreadyBlocked' USING ERRCODE = 'P0001';
  END IF;
  v_open := public.account_responsibilities(p_user);
  IF (v_open ->> 'balance')::numeric <> 0 THEN RAISE EXCEPTION 'suc:account_balance' USING ERRCODE = 'P0001'; END IF;
  IF (v_open ->> 'branches')::int + (v_open ->> 'vehicles')::int + (v_open ->> 'tasks')::int + (v_open ->> 'trips')::int + (v_open ->> 'work')::int > 0 THEN
    RAISE EXCEPTION 'suc:account_responsibilities' USING ERRCODE = 'P0001';
  END IF;

  IF p_role IN ('supervisor', 'worker', 'driver') THEN
    SELECT b.id, b.name INTO v_branch, v_name FROM public.branches b WHERE b.id = p_branch AND b.status <> 'inactive';
  ELSIF p_role = 'carwash' THEN
    -- The Sakaka branch they are on, else the first by name.
    v_held := public.account_branch_id(p_user);
    SELECT b.id, p_all_sakaka INTO v_branch, v_name FROM public.branches b
    WHERE public.branch_is_sakaka(b.id) ORDER BY (b.id IS NOT DISTINCT FROM v_held) DESC, b.name LIMIT 1;
  END IF;
  IF p_role IN ('supervisor', 'worker', 'driver', 'carwash') AND (v_branch IS NULL OR v_name IS NULL) THEN
    RAISE EXCEPTION 'suc:account_invalidBranch' USING ERRCODE = 'P0001';
  END IF;

  UPDATE auth.users u SET
    raw_app_meta_data = (u.raw_app_meta_data - 'branch_id') || jsonb_build_object('role', p_role)
      || CASE WHEN v_branch IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('branch_id', v_branch) END,
    raw_user_meta_data = CASE WHEN jsonb_typeof(u.raw_user_meta_data -> 'profile') = 'object'
      THEN jsonb_set(u.raw_user_meta_data, '{profile}', ((u.raw_user_meta_data -> 'profile') - 'branch' - 'branchId')
        || CASE WHEN v_branch IS NULL THEN '{}'::jsonb ELSE jsonb_build_object('branch', v_name, 'branchId', v_branch) END)
      ELSE u.raw_user_meta_data END,
    updated_at = now()
  WHERE u.id = p_user;

  INSERT INTO public.account_status_events (user_id, action, actor_id, role_from, role_to) VALUES (p_user, 'role_changed', p_admin, v_from, p_role);
  DELETE FROM auth.refresh_tokens WHERE user_id = p_user::text;
  DELETE FROM auth.sessions WHERE user_id = p_user;
  PERFORM public.live_send('live:user:' || p_user, 'accounts', NULL, NULL);
  PERFORM public.live_send('live:role:admin', 'accounts', NULL, NULL);
  RETURN v_branch;
END;
$$;
REVOKE ALL ON FUNCTION public.account_set_role(uuid, uuid, text, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_set_role(uuid, uuid, text, uuid, text) TO service_role;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261230210000', 'account_role_change') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (the history rows of role changes are kept, so the action list stays as it is):
--   BEGIN;
--   DROP FUNCTION public.account_set_role(uuid, uuid, text, uuid, text);
--   CREATE OR REPLACE FUNCTION public.request_app_role() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
--     SELECT nullif(auth.jwt() -> 'app_metadata' ->> 'role', '')
--     WHERE NOT EXISTS (SELECT 1 FROM public.account_status s WHERE s.user_id = auth.uid()); $$;
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261230210000';
--   COMMIT;
