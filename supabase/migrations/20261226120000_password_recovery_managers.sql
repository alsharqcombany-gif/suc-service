-- Password recovery is managed by an Admin or the Developer, each alone (user decision 2026-12-26).
--
-- Replaces the decision of 2026-12-24 that two people are always needed. Now any manager (an active Admin or Developer):
--   * makes a code for any other active account, an Admin's included;
--   * confirms the person by the number they read out, also when the same manager made the code.
-- What stays (20261224210000): the code alone opens nothing, the number must come from the person's device, the minutes,
-- one use, wrong tries, codes per hour, the audit log, and the notices to the person and the Admins.
-- Nobody manages their own account, and no code opens the Developer's account.
--
-- EFFECT ON EXISTING DATA: none. The app version before this one keeps working: it still lets only the Developer make
-- codes and only an Admin confirm. Safe to re-run. Rollback: end of file.

BEGIN;

-- Who can manage the recovery of an account: active Admins and the Developer, never the account itself.
CREATE OR REPLACE FUNCTION public.password_recovery_managers(p_user uuid)
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT u.id FROM auth.users u
   WHERE u.raw_app_meta_data ->> 'role' IN ('admin', 'developer') AND u.id <> p_user AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= now())
     AND NOT EXISTS (SELECT 1 FROM public.account_status s WHERE s.user_id = u.id);
$$;

CREATE OR REPLACE FUNCTION public.password_recovery_create(p_user uuid, p_actor uuid, p_code_hash text)
RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_expires timestamptz := now() + interval '10 minutes';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.password_recovery_managers(p_user) m WHERE m = p_actor) THEN
    RAISE EXCEPTION 'suc:recovery_forbidden' USING ERRCODE = 'P0001';
  END IF;
  -- One at a time for the manager and the account, so two clicks cannot pass the limits together.
  PERFORM pg_advisory_xact_lock(hashtext('suc-recovery'), hashtext(p_actor::text));
  PERFORM pg_advisory_xact_lock(hashtext('suc-account'), hashtext(p_user::text));
  IF NOT public.password_recovery_allowed(p_user) THEN RAISE EXCEPTION 'suc:recovery_account' USING ERRCODE = 'P0001'; END IF;
  IF (SELECT count(*) FROM public.password_recovery_codes c WHERE c.user_id = p_user AND c.created_at > now() - interval '1 hour') >= 5
     OR (SELECT count(*) FROM public.password_recovery_codes c WHERE c.created_by = p_actor AND c.created_at > now() - interval '1 hour') >= 30 THEN
    RAISE EXCEPTION 'suc:recovery_limit' USING ERRCODE = 'P0001';
  END IF;
  -- The lasting record is the audit log.
  DELETE FROM public.password_recovery_codes c WHERE c.created_at < now() - interval '30 days';
  UPDATE public.password_recovery_codes c SET revoked_at = now() WHERE c.user_id = p_user AND c.used_at IS NULL AND c.revoked_at IS NULL;
  INSERT INTO public.password_recovery_codes (user_id, code_hash, created_by, expires_at) VALUES (p_user, p_code_hash, p_actor, v_expires);
  RETURN v_expires;
END;
$$;

-- As before: the Admins who can confirm it are told. The Developer has no notifications (user decision
-- 2026-12-26) and sees the request on their Users page.
CREATE OR REPLACE FUNCTION public.password_recovery_verify(p_email text, p_code_hash text, p_ticket_hash text, p_confirm_hash text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_user uuid;
  v_code public.password_recovery_codes;
BEGIN
  SELECT u.id INTO v_user FROM auth.users u WHERE u.email = lower(p_email) AND u.is_sso_user = false AND u.deleted_at IS NULL;
  SELECT * INTO v_code FROM public.password_recovery_codes c WHERE c.user_id = v_user AND c.used_at IS NULL AND c.revoked_at IS NULL FOR UPDATE;
  IF v_code.id IS NULL OR v_code.verified_at IS NOT NULL OR v_code.expires_at <= now() OR NOT public.password_recovery_allowed(v_user) THEN
    RETURN jsonb_build_object('result', 'none', 'user', v_user);
  END IF;
  IF v_code.code_hash IS DISTINCT FROM p_code_hash THEN
    UPDATE public.password_recovery_codes c SET attempts = c.attempts + 1, revoked_at = CASE WHEN c.attempts + 1 >= 5 THEN now() END WHERE c.id = v_code.id;
    RETURN jsonb_build_object('result', CASE WHEN v_code.attempts + 1 >= 5 THEN 'locked' ELSE 'wrong' END, 'user', v_user);
  END IF;
  UPDATE public.password_recovery_codes c SET verified_at = now(), ticket_hash = p_ticket_hash, ticket_expires_at = now() + interval '30 minutes', confirm_hash = p_confirm_hash WHERE c.id = v_code.id;
  INSERT INTO public.notifications (recipient_id, category, priority, title, body)
  SELECT v_user, 'approvals', 'normal', 'recovery:asked', '{}'
  UNION ALL
  SELECT m, 'approvals', 'urgent', 'recovery:confirm', json_build_object('id', v_code.id, 'name', left(coalesce(nullif(btrim(u.raw_app_meta_data ->> 'full_name'), ''), u.raw_app_meta_data ->> 'username', '—'), 200))::text
    FROM auth.users u, public.password_recovery_managers(v_user) m JOIN auth.users a ON a.id = m AND a.raw_app_meta_data ->> 'role' = 'admin' WHERE u.id = v_user;
  RETURN jsonb_build_object('result', 'ok', 'user', v_user);
END;
$$;

-- Requests a manager can confirm now (never their own).
CREATE OR REPLACE FUNCTION public.password_recovery_waiting(p_actor uuid)
RETURNS TABLE (id uuid, user_id uuid, asked_at timestamptz, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, c.user_id, c.verified_at, c.ticket_expires_at FROM public.password_recovery_codes c
   WHERE c.verified_at IS NOT NULL AND c.confirmed_at IS NULL AND c.used_at IS NULL AND c.revoked_at IS NULL AND c.ticket_expires_at > now()
     AND public.password_recovery_allowed(c.user_id) AND p_actor IN (SELECT public.password_recovery_managers(c.user_id))
   ORDER BY c.verified_at;
$$;

-- A manager's answer, as before, except that whoever made the code may give it too.
CREATE OR REPLACE FUNCTION public.password_recovery_confirm(p_id uuid, p_actor uuid, p_confirm_hash text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_code public.password_recovery_codes;
  v_result text;
BEGIN
  SELECT * INTO v_code FROM public.password_recovery_codes c WHERE c.id = p_id FOR UPDATE;
  IF p_actor IS NULL OR p_actor NOT IN (SELECT public.password_recovery_managers(coalesce(v_code.user_id, '00000000-0000-0000-0000-000000000000'::uuid))) THEN
    RAISE EXCEPTION 'suc:recovery_forbidden' USING ERRCODE = 'P0001';
  END IF;
  IF v_code.id IS NULL OR v_code.verified_at IS NULL OR v_code.confirmed_at IS NOT NULL OR v_code.used_at IS NOT NULL OR v_code.revoked_at IS NOT NULL
     OR v_code.ticket_expires_at <= now() OR NOT public.password_recovery_allowed(v_code.user_id) THEN
    RETURN jsonb_build_object('result', 'none', 'user', v_code.user_id);
  END IF;
  IF p_confirm_hash IS NULL THEN
    UPDATE public.password_recovery_codes c SET revoked_at = now() WHERE c.id = p_id;
    v_result := 'denied';
  ELSIF v_code.confirm_hash IS DISTINCT FROM p_confirm_hash THEN
    UPDATE public.password_recovery_codes c SET confirm_attempts = c.confirm_attempts + 1, revoked_at = CASE WHEN c.confirm_attempts + 1 >= 3 THEN now() END WHERE c.id = p_id;
    v_result := CASE WHEN v_code.confirm_attempts + 1 >= 3 THEN 'locked' ELSE 'wrong' END;
  ELSE
    UPDATE public.password_recovery_codes c SET confirmed_at = now(), confirmed_by = p_actor, ticket_expires_at = now() + interval '10 minutes' WHERE c.id = p_id;
    v_result := 'ok';
  END IF;
  RETURN jsonb_build_object('result', v_result, 'user', v_code.user_id);
END;
$$;

-- Nothing uses it any more: only the functions above did.
DROP FUNCTION IF EXISTS public.password_recovery_admins(uuid);

REVOKE ALL ON FUNCTION public.password_recovery_managers(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.password_recovery_managers(uuid) TO service_role;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261226120000', 'password_recovery_managers') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback: back to two people. Run 20261224210000_password_recovery.sql again (it restores its own versions of the four
-- functions and password_recovery_admins), then:
--   BEGIN;
--   DROP FUNCTION public.password_recovery_managers(uuid);
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261226120000';
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;
