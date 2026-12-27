-- Password recovery in fewer steps (user decision 2026-12-27).
--
-- Before: a manager made a code first; the person typed it; their device showed a number; the manager called and typed it.
-- Now: the person asks for a code with their name, email or phone; if the account exists the Admins are told; an Admin or
-- the Developer makes the code (password_recovery_create, unchanged) and sends it; the right code opens the new password form at once.
-- The check of who the person is ("the number they read out") is gone by the user's decision: whoever holds the code gets in.
-- What stays: 10 minutes, one use, 5 wrong tries, codes per hour, only a keyed hash is stored, never the Developer's, a
-- suspended or a role-less account, nobody manages their own, the audit log, and the notices to the person and the Admins.
--   * One open request per account, for 24 hours. Asking again tells the Admins again, at most every 2 minutes; at most
--     3 new requests an hour for an account. While a code is waiting to be typed, nothing new is sent.
--   * The answer says whether an account was found; the app never shows that to the person.
--
-- EFFECT ON EXISTING DATA: none. One constraint of password_recovery_codes no longer asks for the number's hash.
-- The functions of the old way stay (password_recovery_verify, _waiting, _confirm), so the app version before this one
-- keeps working. Safe to re-run. Rollback: end of file.

BEGIN;

CREATE TABLE IF NOT EXISTS public.password_recovery_requests (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  asked_at    timestamptz NOT NULL DEFAULT now(),
  -- The code was used, the request was refused (refused_by), or its 24 hours passed.
  closed_at   timestamptz,
  refused_by  uuid        REFERENCES auth.users (id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS password_recovery_requests_open_key ON public.password_recovery_requests (user_id) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS password_recovery_requests_user_idx ON public.password_recovery_requests (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS password_recovery_requests_refused_idx ON public.password_recovery_requests (refused_by) WHERE refused_by IS NOT NULL;
ALTER TABLE public.password_recovery_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.password_recovery_requests FORCE ROW LEVEL SECURITY;
-- Written by the functions below only. It holds no secret: the server key may read it.
REVOKE ALL ON public.password_recovery_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.password_recovery_requests TO service_role;

ALTER TABLE public.password_recovery_codes DROP CONSTRAINT IF EXISTS password_recovery_codes_ticket;
ALTER TABLE public.password_recovery_codes ADD CONSTRAINT password_recovery_codes_ticket CHECK (num_nonnulls(verified_at, ticket_hash, ticket_expires_at) IN (0, 3));

-- "Forgot password". result 'sent': the Admins were told. 'waiting': they were told a moment ago, or the code is already made.
-- 'limit': too many this hour. 'none': no such account, or it can have no code. "user" is for the audit log.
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
  IF EXISTS (SELECT 1 FROM public.password_recovery_codes c WHERE c.user_id = v_user AND c.verified_at IS NULL AND c.used_at IS NULL AND c.revoked_at IS NULL AND c.expires_at > now()) THEN
    RETURN jsonb_build_object('result', 'waiting', 'user', v_user);
  END IF;
  -- The lasting record is the audit log.
  DELETE FROM public.password_recovery_requests r WHERE r.created_at < now() - interval '30 days';
  UPDATE public.password_recovery_requests r SET closed_at = now() WHERE r.user_id = v_user AND r.closed_at IS NULL AND r.asked_at <= now() - interval '24 hours';
  SELECT * INTO v_open FROM public.password_recovery_requests r WHERE r.user_id = v_user AND r.closed_at IS NULL FOR UPDATE;
  IF v_open.id IS NOT NULL THEN
    IF v_open.asked_at > now() - interval '2 minutes' THEN RETURN jsonb_build_object('result', 'waiting', 'user', v_user); END IF;
    UPDATE public.password_recovery_requests r SET asked_at = now() WHERE r.id = v_open.id;
  ELSE
    IF (SELECT count(*) FROM public.password_recovery_requests r WHERE r.user_id = v_user AND r.created_at > now() - interval '1 hour') >= 3 THEN
      RETURN jsonb_build_object('result', 'limit', 'user', v_user);
    END IF;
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

-- Requests a manager can answer now (never their own). code_until: a code is already made and works until then.
CREATE OR REPLACE FUNCTION public.password_recovery_open_requests(p_actor uuid)
RETURNS TABLE (id uuid, user_id uuid, asked_at timestamptz, code_until timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT r.id, r.user_id, r.asked_at,
         (SELECT c.expires_at FROM public.password_recovery_codes c WHERE c.user_id = r.user_id AND c.verified_at IS NULL AND c.used_at IS NULL AND c.revoked_at IS NULL AND c.expires_at > now())
    FROM public.password_recovery_requests r
   WHERE r.closed_at IS NULL AND r.asked_at > now() - interval '24 hours'
     AND public.password_recovery_allowed(r.user_id) AND p_actor IN (SELECT public.password_recovery_managers(r.user_id))
   ORDER BY r.asked_at;
$$;

-- A manager refuses a request: it ends, and so does a code made for it. Returns the account; null when no such request is open.
CREATE OR REPLACE FUNCTION public.password_recovery_refuse(p_id uuid, p_actor uuid)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_user uuid;
BEGIN
  SELECT r.user_id INTO v_user FROM public.password_recovery_requests r WHERE r.id = p_id;
  IF v_user IS NULL THEN RETURN NULL; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('suc-account'), hashtext(v_user::text));
  IF NOT EXISTS (SELECT 1 FROM public.password_recovery_managers(v_user) m WHERE m = p_actor) THEN
    RAISE EXCEPTION 'suc:recovery_forbidden' USING ERRCODE = 'P0001';
  END IF;
  UPDATE public.password_recovery_requests r SET closed_at = now(), refused_by = p_actor WHERE r.id = p_id AND r.closed_at IS NULL;
  IF NOT FOUND THEN RETURN NULL; END IF;
  UPDATE public.password_recovery_codes c SET revoked_at = now() WHERE c.user_id = v_user AND c.verified_at IS NULL AND c.used_at IS NULL AND c.revoked_at IS NULL;
  RETURN v_user;
END;
$$;

-- The code typed by the person. 'ok': this device may set one password within 10 minutes. 'wrong': counted. 'locked': that
-- was the fifth wrong try. 'none': no code that can be used. The app shows the same message for the last three.
CREATE OR REPLACE FUNCTION public.password_recovery_redeem(p_email text, p_code_hash text, p_ticket_hash text)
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
  -- Giving the code is the manager's consent: nothing else is asked.
  UPDATE public.password_recovery_codes c SET verified_at = now(), ticket_hash = p_ticket_hash, ticket_expires_at = now() + interval '10 minutes', confirmed_at = now(), confirmed_by = c.created_by WHERE c.id = v_code.id;
  UPDATE public.password_recovery_requests r SET closed_at = now() WHERE r.user_id = v_user AND r.closed_at IS NULL;
  RETURN jsonb_build_object('result', 'ok', 'user', v_user);
END;
$$;

DO $$
DECLARE f regprocedure;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.password_recovery_request(text)', 'public.password_recovery_open_requests(uuid)',
    'public.password_recovery_refuse(uuid, uuid)', 'public.password_recovery_redeem(text, text, text)']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261227150000', 'password_recovery_requests') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (open requests end; passwords already set stay). The app version before this one then works as before:
--   BEGIN;
--   DROP FUNCTION public.password_recovery_redeem(text, text, text);
--   DROP FUNCTION public.password_recovery_refuse(uuid, uuid);
--   DROP FUNCTION public.password_recovery_open_requests(uuid);
--   DROP FUNCTION public.password_recovery_request(text);
--   DROP TABLE public.password_recovery_requests;
--   DELETE FROM public.notifications WHERE title = 'recovery:request';
--   DELETE FROM public.password_recovery_codes WHERE verified_at IS NOT NULL AND confirm_hash IS NULL;
--   ALTER TABLE public.password_recovery_codes DROP CONSTRAINT password_recovery_codes_ticket;
--   ALTER TABLE public.password_recovery_codes ADD CONSTRAINT password_recovery_codes_ticket CHECK (num_nonnulls(verified_at, ticket_hash, ticket_expires_at, confirm_hash) IN (0, 4));
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261227150000';
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;
