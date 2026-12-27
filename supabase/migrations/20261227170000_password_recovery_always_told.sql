-- Every request for a password recovery code reaches the Admins (user report 2026-12-27).
--
-- Before: while a code made earlier (from the person's profile) had not been used, a new request was dropped without a
-- word: no request, no notification. A fourth request within an hour was dropped the same way. Now a request is always
-- opened, or the open one renewed, and the Admins are told every time; it shows that a code is already made. The app
-- limits how often: 3 requests from a device, then 10 minutes (user decision 2026-12-27), and 10 per account and
-- per network address in 15 minutes.
--
-- EFFECT ON EXISTING DATA: none, one function is replaced. Safe to re-run.
-- Rollback: run the CREATE OR REPLACE FUNCTION public.password_recovery_request of 20261227150000 again.

BEGIN;

-- "Forgot password". result 'sent': the Admins were told. 'none': no such account, or it can
-- have no code. "user" is for the audit log.
CREATE OR REPLACE FUNCTION public.password_recovery_request(p_email text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_user uuid;
  v_name text;
  v_open public.password_recovery_requests;
BEGIN
  SELECT u.id, left(coalesce(nullif(btrim(u.raw_app_meta_data ->> 'full_name'), ''), u.raw_app_meta_data ->> 'username', '—'), 200) INTO v_user, v_name
    FROM auth.users u WHERE u.email = lower(p_email) AND u.is_sso_user = false AND u.deleted_at IS NULL;
  IF v_user IS NULL OR NOT public.password_recovery_allowed(v_user) THEN RETURN jsonb_build_object('result', 'none', 'user', v_user); END IF;
  PERFORM pg_advisory_xact_lock(hashtext('suc-account'), hashtext(v_user::text));
  -- The lasting record is the audit log.
  DELETE FROM public.password_recovery_requests r WHERE r.created_at < now() - interval '30 days';
  UPDATE public.password_recovery_requests r SET closed_at = now() WHERE r.user_id = v_user AND r.closed_at IS NULL AND r.asked_at <= now() - interval '24 hours';
  SELECT * INTO v_open FROM public.password_recovery_requests r WHERE r.user_id = v_user AND r.closed_at IS NULL FOR UPDATE;
  IF v_open.id IS NOT NULL THEN
    UPDATE public.password_recovery_requests r SET asked_at = now() WHERE r.id = v_open.id;
  ELSE
    INSERT INTO public.password_recovery_requests (user_id) VALUES (v_user) RETURNING * INTO v_open;
    -- On the devices where they are signed in: it may not be them.
    INSERT INTO public.notifications (recipient_id, category, priority, title, body) VALUES (v_user, 'approvals', 'normal', 'recovery:asked', '{}');
  END IF;
  -- The Developer has no notifications (user decision 2026-12-26) and sees the request on their Users page.
  INSERT INTO public.notifications (recipient_id, category, priority, title, body)
  SELECT m, 'approvals', 'urgent', 'recovery:request', json_build_object('id', v_open.id, 'name', v_name)::text
    FROM public.password_recovery_managers(v_user) m JOIN auth.users a ON a.id = m AND a.raw_app_meta_data ->> 'role' = 'admin';
  RETURN jsonb_build_object('result', 'sent', 'user', v_user);
END;
$$;

REVOKE ALL ON FUNCTION public.password_recovery_request(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.password_recovery_request(text) TO service_role;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261227170000', 'password_recovery_always_told') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;
