-- Password recovery with the Developer's help (user request 2026-12-24).
--
-- The Developer creates a one-time code for one account and tells it to the person; on any device the person types
-- their username, email or mobile number and the code. The code alone opens nothing (user decision 2026-12-24: the
-- Developer helps, but must not be able to get in): that device then shows a 4-digit number, and an Admin, who calls
-- the person on their registered phone, types the number the person reads out. Only then can that device, and no
-- other, set a new password.
--   * Two different people are always needed, and the Admin is never shown the number: it must come from the person.
--   * The Admin has 30 minutes and 3 tries. An Admin's own account needs another Admin, never themselves.
--   * Only a keyed hash of the code is stored (HMAC made by the app; its key is never in the database), so neither the
--     table nor a backup lets anyone find the code. The code itself is shown once, to the Developer.
--   * A code works for 10 minutes, for its own account, once, and stops after 5 wrong tries. A new one cancels the last.
--   * A right code gives that device a random ticket (only its hash is stored). Once confirmed it sets one password within 10 minutes.
--   * At most 5 codes an hour for an account and 30 for the Developer. The app also limits tries per account.
--   * Never the Developer's own account, a suspended or closed account, or one without a role; checked at every step.
--   * The person is told when a code is accepted, and with the Admins when the password is set, which ends every session.
-- Nothing here reads or stores a password: the app sets it through Supabase Auth.
--
-- EFFECT ON EXISTING DATA: none. The app version before this one never calls it. Safe to re-run. Rollback: end of file.

BEGIN;

CREATE TABLE IF NOT EXISTS public.password_recovery_codes (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  code_hash         text        NOT NULL CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  created_by        uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL,
  attempts          smallint    NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  verified_at       timestamptz,
  ticket_hash       text        UNIQUE CHECK (ticket_hash ~ '^[0-9a-f]{64}$'),
  ticket_expires_at timestamptz,
  confirm_hash      text        CHECK (confirm_hash ~ '^[0-9a-f]{64}$'),
  confirm_attempts  smallint    NOT NULL DEFAULT 0 CHECK (confirm_attempts BETWEEN 0 AND 3),
  confirmed_at      timestamptz,
  confirmed_by      uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  used_at           timestamptz,
  revoked_at        timestamptz,
  CONSTRAINT password_recovery_codes_ticket CHECK (num_nonnulls(verified_at, ticket_hash, ticket_expires_at, confirm_hash) IN (0, 4)),
  CONSTRAINT password_recovery_codes_confirmed CHECK (confirmed_at IS NULL OR verified_at IS NOT NULL),
  CONSTRAINT password_recovery_codes_used CHECK (used_at IS NULL OR confirmed_at IS NOT NULL)
);
-- One open code per account.
CREATE UNIQUE INDEX IF NOT EXISTS password_recovery_codes_open_key ON public.password_recovery_codes (user_id) WHERE used_at IS NULL AND revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS password_recovery_codes_user_idx ON public.password_recovery_codes (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS password_recovery_codes_creator_idx ON public.password_recovery_codes (created_by, created_at DESC);
ALTER TABLE public.password_recovery_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.password_recovery_codes FORCE ROW LEVEL SECURITY;
-- Not even the server key reads it: only the functions below do. Useless in a restore, so not in backups either.
REVOKE ALL ON public.password_recovery_codes FROM PUBLIC, anon, authenticated, service_role, backup_reader;

-- An Admin who can confirm the recovery of an account: active, and not the account itself.
CREATE OR REPLACE FUNCTION public.password_recovery_admins(p_user uuid)
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT u.id FROM auth.users u
   WHERE u.raw_app_meta_data ->> 'role' = 'admin' AND u.id <> p_user AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= now())
     AND NOT EXISTS (SELECT 1 FROM public.account_status s WHERE s.user_id = u.id);
$$;

-- An account a code may be made for or used on.
CREATE OR REPLACE FUNCTION public.password_recovery_allowed(p_user uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.users u
    WHERE u.id = p_user AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= now())
      AND coalesce(u.raw_app_meta_data ->> 'role', 'developer') <> 'developer'
      AND NOT EXISTS (SELECT 1 FROM public.account_status s WHERE s.user_id = u.id));
$$;

CREATE OR REPLACE FUNCTION public.password_recovery_create(p_user uuid, p_actor uuid, p_code_hash text)
RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_expires timestamptz := now() + interval '10 minutes';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_actor AND u.raw_app_meta_data ->> 'role' = 'developer'
                   AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= now())) THEN
    RAISE EXCEPTION 'suc:recovery_forbidden' USING ERRCODE = 'P0001';
  END IF;
  -- One at a time for the Developer and the account, so two clicks cannot pass the limits together.
  PERFORM pg_advisory_xact_lock(hashtext('suc-recovery'), hashtext(p_actor::text));
  PERFORM pg_advisory_xact_lock(hashtext('suc-account'), hashtext(p_user::text));
  IF NOT public.password_recovery_allowed(p_user) THEN RAISE EXCEPTION 'suc:recovery_account' USING ERRCODE = 'P0001'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.password_recovery_admins(p_user)) THEN RAISE EXCEPTION 'suc:recovery_admin' USING ERRCODE = 'P0001'; END IF;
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

-- Cancels the open code of an account (the app could not record that it was made).
CREATE OR REPLACE FUNCTION public.password_recovery_revoke(p_user uuid)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.password_recovery_codes c SET revoked_at = now() WHERE c.user_id = p_user AND c.used_at IS NULL AND c.revoked_at IS NULL;
$$;

-- result 'ok': the ticket now waits for an Admin; they and the person are told. 'wrong': counted. 'locked': that was the fifth wrong try. 'none': no code that
-- can be used. The app shows the same message for the last three; "user" (null when unknown) is for the audit log.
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
  SELECT a, 'approvals', 'urgent', 'recovery:confirm', json_build_object('id', v_code.id, 'name', left(coalesce(nullif(btrim(u.raw_app_meta_data ->> 'full_name'), ''), u.raw_app_meta_data ->> 'username', '—'), 200))::text
    FROM auth.users u, public.password_recovery_admins(v_user) a WHERE u.id = v_user;
  RETURN jsonb_build_object('result', 'ok', 'user', v_user);
END;
$$;

-- What a device's ticket can do now: 'waiting' for an Admin, 'open' (may set a password), null (neither). Nothing changes.
CREATE OR REPLACE FUNCTION public.password_recovery_state(p_ticket_hash text)
RETURNS TABLE (state text, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE WHEN c.confirmed_at IS NULL THEN 'waiting' ELSE 'open' END, c.ticket_expires_at FROM public.password_recovery_codes c
   WHERE c.ticket_hash = p_ticket_hash AND c.used_at IS NULL AND c.revoked_at IS NULL AND c.ticket_expires_at > now() AND public.password_recovery_allowed(c.user_id);
$$;

-- Requests an Admin can confirm now (never their own).
CREATE OR REPLACE FUNCTION public.password_recovery_waiting(p_actor uuid)
RETURNS TABLE (id uuid, user_id uuid, asked_at timestamptz, expires_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id, c.user_id, c.verified_at, c.ticket_expires_at FROM public.password_recovery_codes c
   WHERE c.verified_at IS NOT NULL AND c.confirmed_at IS NULL AND c.used_at IS NULL AND c.revoked_at IS NULL AND c.ticket_expires_at > now()
     AND public.password_recovery_allowed(c.user_id) AND p_actor IN (SELECT public.password_recovery_admins(c.user_id))
   ORDER BY c.verified_at;
$$;

-- An Admin's answer. p_confirm_hash: the number the person read out; null: refused (not them). 'ok': that device may set
-- a password for 10 minutes. 'wrong': counted. 'locked': that was the third wrong number, the request ended.
-- 'denied': refused, the request ended. 'none': no such request is waiting. "user" is for the audit log.
CREATE OR REPLACE FUNCTION public.password_recovery_confirm(p_id uuid, p_actor uuid, p_confirm_hash text)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_code public.password_recovery_codes;
  v_result text;
BEGIN
  SELECT * INTO v_code FROM public.password_recovery_codes c WHERE c.id = p_id FOR UPDATE;
  IF p_actor IS NULL OR p_actor IS NOT DISTINCT FROM v_code.created_by OR p_actor NOT IN (SELECT public.password_recovery_admins(coalesce(v_code.user_id, '00000000-0000-0000-0000-000000000000'::uuid))) THEN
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

-- Uses a confirmed ticket up and returns its account; null when it cannot be used. One caller wins.
CREATE OR REPLACE FUNCTION public.password_recovery_use(p_ticket_hash text)
RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.password_recovery_codes c SET used_at = now()
   WHERE c.ticket_hash = p_ticket_hash AND c.confirmed_at IS NOT NULL AND c.used_at IS NULL AND c.revoked_at IS NULL AND c.ticket_expires_at > now() AND public.password_recovery_allowed(c.user_id)
  RETURNING c.user_id;
$$;

-- Supabase refused the password (for example too weak): the same ticket may try another, within its time.
CREATE OR REPLACE FUNCTION public.password_recovery_reopen(p_ticket_hash text)
RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  WITH reopened AS (
    UPDATE public.password_recovery_codes c SET used_at = NULL
     WHERE c.ticket_hash = p_ticket_hash AND c.used_at > now() - interval '1 minute' AND c.revoked_at IS NULL AND c.ticket_expires_at > now()
       AND NOT EXISTS (SELECT 1 FROM public.password_recovery_codes o WHERE o.user_id = c.user_id AND o.id <> c.id AND o.used_at IS NULL AND o.revoked_at IS NULL)
    RETURNING 1)
  SELECT EXISTS (SELECT 1 FROM reopened);
$$;

-- After the new password is set: ends every session of the account, lets it sign in at once even after many wrong
-- passwords (p_login_buckets: hashed sign-in counters), and tells the person and the Admins.
CREATE OR REPLACE FUNCTION public.password_recovery_finish(p_ticket_hash text, p_name text, p_login_buckets text[])
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_user uuid;
BEGIN
  SELECT c.user_id INTO v_user FROM public.password_recovery_codes c WHERE c.ticket_hash = p_ticket_hash AND c.used_at IS NOT NULL;
  IF v_user IS NULL THEN RAISE EXCEPTION 'suc:recovery_ticket' USING ERRCODE = 'P0001'; END IF;
  DELETE FROM auth.refresh_tokens WHERE user_id = v_user::text;
  DELETE FROM auth.sessions WHERE user_id = v_user;
  DELETE FROM public.registration_rate_limits r WHERE r.bucket = ANY (coalesce(p_login_buckets, ARRAY[]::text[]));
  INSERT INTO public.notifications (recipient_id, category, priority, title, body)
  SELECT u.id, 'approvals', 'normal', CASE WHEN u.id = v_user THEN 'recovery:own' ELSE 'recovery:done' END, json_build_object('name', left(coalesce(p_name, '—'), 200))::text
    FROM auth.users u
   WHERE u.id = v_user OR (u.raw_app_meta_data ->> 'role' = 'admin' AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until <= now()));
  PERFORM public.live_send('live:user:' || v_user, 'accounts', NULL, NULL);
END;
$$;

DO $$
DECLARE f regprocedure;
BEGIN
  FOREACH f IN ARRAY ARRAY['public.password_recovery_admins(uuid)', 'public.password_recovery_allowed(uuid)', 'public.password_recovery_create(uuid, uuid, text)', 'public.password_recovery_revoke(uuid)',
    'public.password_recovery_verify(text, text, text, text)', 'public.password_recovery_state(text)', 'public.password_recovery_waiting(uuid)',
    'public.password_recovery_confirm(uuid, uuid, text)', 'public.password_recovery_use(text)',
    'public.password_recovery_reopen(text)', 'public.password_recovery_finish(text, text, text[])']::regprocedure[] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261224210000', 'password_recovery') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (open codes stop working; passwords already set stay):
--   BEGIN;
--   DROP FUNCTION public.password_recovery_finish(text, text, text[]);
--   DROP FUNCTION public.password_recovery_reopen(text);
--   DROP FUNCTION public.password_recovery_use(text);
--   DROP FUNCTION public.password_recovery_confirm(uuid, uuid, text);
--   DROP FUNCTION public.password_recovery_waiting(uuid);
--   DROP FUNCTION public.password_recovery_state(text);
--   DROP FUNCTION public.password_recovery_verify(text, text, text, text);
--   DROP FUNCTION public.password_recovery_revoke(uuid);
--   DROP FUNCTION public.password_recovery_create(uuid, uuid, text);
--   DROP FUNCTION public.password_recovery_allowed(uuid);
--   DROP FUNCTION public.password_recovery_admins(uuid);
--   DELETE FROM public.notifications WHERE title LIKE 'recovery:%';
--   DROP TABLE public.password_recovery_codes;
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261224210000';
--   COMMIT;
