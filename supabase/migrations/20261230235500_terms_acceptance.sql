-- Every account must agree to the current terms before it uses the system (user request 2026-12-30).
--
-- 1. terms_versions: the versions of the terms. The current one is the last published. The text itself is in the app
--    (features/terms/content.ts), whose TERMS_VERSION must be the current one here for an agreement to be stored.
-- 2. terms_acceptances: one row per account and version, written once and never changed or replaced. No foreign key to
--    auth.users, so the record stays whatever happens to the account.
-- 3. terms_enforcement: who is asked. 'off' (as this migration leaves it), 'listed' (a trial: only the accounts named), 'all'.
-- 4. terms_pending(user): the version the account still has to agree to, or null. The app asks it before every page and
--    operation. request_app_role() asks it too, and everything a signed-in account can reach directly in the database
--    (row policies, chat functions, live channels) goes through that function: nothing opens by calling Supabase directly.
-- 5. terms_accept(user, version): stores the agreement with the server's time. Called by the app's server only.
-- 6. terms_enforce(scope, accounts) and terms_publish(version): start asking; both leave the critical notification with
--    every account that has not agreed, and take it back from those no longer asked.
--
-- EFFECT ON EXISTING DATA: none is changed or removed. Agreements given on the account request form (kept in
-- app_metadata.terms) are copied here. Nobody is asked anything until terms_enforce() is run.
-- ORDER: apply this, deploy the app version that shows the agreement window, then run terms_enforce(). Asking before that
-- deployment would close the chat and live updates to people who have no window to agree in.
-- A NEW VERSION LATER: deploy the app with the new text and TERMS_VERSION, then run terms_publish('<version>').
-- Safe to re-run. Rollback: end of file.

BEGIN;

CREATE TABLE IF NOT EXISTS public.terms_versions (
  version text PRIMARY KEY CHECK (char_length(version) BETWEEN 1 AND 20),
  published_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
INSERT INTO public.terms_versions (version) VALUES ('1.0') ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS public.terms_acceptances (
  user_id uuid NOT NULL,
  version text NOT NULL REFERENCES public.terms_versions (version),
  accepted_at timestamptz NOT NULL DEFAULT now(),
  -- app: pressed the button of the agreement window. registration: ticked on the account request form.
  source text NOT NULL DEFAULT 'app' CHECK (source IN ('app', 'registration')),
  -- The role the account had when it agreed.
  role text,
  PRIMARY KEY (user_id, version)
);
COMMENT ON TABLE public.terms_acceptances IS 'Agreements to the terms: written once by terms_accept(), never changed.';

CREATE TABLE IF NOT EXISTS public.terms_enforcement (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  scope text NOT NULL DEFAULT 'off' CHECK (scope IN ('off', 'listed', 'all')),
  accounts uuid[] NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.terms_enforcement DEFAULT VALUES ON CONFLICT DO NOTHING;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['terms_versions', 'terms_acceptances', 'terms_enforcement'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated, service_role', t);
    -- Written only by the functions below.
    EXECUTE format('GRANT SELECT ON public.%I TO service_role', t);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'backup_reader') THEN
      EXECUTE format('GRANT SELECT ON public.%I TO backup_reader', t);
    END IF;
  END LOOP;
END $$;

-- An agreement is a record: not even the functions' owner changes or removes one by mistake.
CREATE OR REPLACE FUNCTION public.terms_acceptances_final()
RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'agreements to the terms are never changed' USING ERRCODE = '42501';
END;
$$;
REVOKE ALL ON FUNCTION public.terms_acceptances_final() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS terms_acceptances_final ON public.terms_acceptances;
CREATE TRIGGER terms_acceptances_final BEFORE UPDATE OR DELETE ON public.terms_acceptances FOR EACH ROW EXECUTE FUNCTION public.terms_acceptances_final();

CREATE OR REPLACE FUNCTION public.terms_current()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT v.version FROM public.terms_versions v ORDER BY v.published_at DESC, v.version DESC LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.terms_pending(p_user uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.version
  FROM (SELECT public.terms_current() AS version) c, public.terms_enforcement e
  WHERE p_user IS NOT NULL
    AND (e.scope = 'all' OR (e.scope = 'listed' AND p_user = ANY (e.accounts)))
    AND NOT EXISTS (SELECT 1 FROM public.terms_acceptances a WHERE a.user_id = p_user AND a.version = c.version);
$$;

-- As before (20261223120000: the role of the token while it is still the account's, never for a closed account), and now
-- never for an account that has not agreed to the current terms.
CREATE OR REPLACE FUNCTION public.request_app_role()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT nullif(auth.jwt() -> 'app_metadata' ->> 'role', '')
  WHERE NOT EXISTS (SELECT 1 FROM public.account_status s WHERE s.user_id = auth.uid())
    AND EXISTS (SELECT 1 FROM auth.users u
                WHERE u.id = auth.uid() AND u.raw_app_meta_data ->> 'role' = auth.jwt() -> 'app_metadata' ->> 'role')
    AND public.terms_pending(auth.uid()) IS NULL;
$$;

-- The time of the agreement (the first one, when pressed twice); null: that is not the current version, so nothing is stored.
CREATE OR REPLACE FUNCTION public.terms_accept(p_user uuid, p_version text)
RETURNS timestamptz LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_role text;
  v_at timestamptz;
BEGIN
  IF p_version IS NULL OR p_version IS DISTINCT FROM public.terms_current() THEN
    RETURN NULL;
  END IF;
  SELECT u.raw_app_meta_data ->> 'role' INTO v_role FROM auth.users u WHERE u.id = p_user;
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'no such account' USING ERRCODE = 'P0002';
  END IF;
  INSERT INTO public.terms_acceptances (user_id, version, role) VALUES (p_user, p_version, v_role) ON CONFLICT DO NOTHING;
  SELECT a.accepted_at INTO v_at FROM public.terms_acceptances a WHERE a.user_id = p_user AND a.version = p_version;
  -- The notification asked for this and nothing else: done, so neither new nor alarming.
  INSERT INTO public.notification_item_acks (user_id, item_key)
    SELECT p_user, 'n:' || n.id FROM public.notifications n WHERE n.recipient_id = p_user AND n.title = 'terms:required'
    ON CONFLICT DO NOTHING;
  UPDATE public.notifications n SET read_at = now() WHERE n.recipient_id = p_user AND n.title = 'terms:required' AND n.read_at IS NULL;
  RETURN v_at;
END;
$$;

-- Agreements ticked on the account request form; the app calls it for a new account.
CREATE OR REPLACE FUNCTION public.terms_from_registration(p_user uuid DEFAULT NULL)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.terms_acceptances (user_id, version, accepted_at, source, role)
  SELECT u.id, v.version, (u.raw_app_meta_data #>> '{terms,at}')::timestamptz, 'registration', u.raw_app_meta_data ->> 'role'
  FROM auth.users u JOIN public.terms_versions v ON v.version = u.raw_app_meta_data #>> '{terms,version}'
  WHERE (p_user IS NULL OR u.id = p_user) AND u.raw_app_meta_data #>> '{terms,at}' IS NOT NULL
  ON CONFLICT DO NOTHING;
$$;
SELECT public.terms_from_registration();

-- One critical notification per account and version for everyone asked who has not agreed. Returns how many were new.
CREATE OR REPLACE FUNCTION public.terms_notify()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE v_count integer;
BEGIN
  DELETE FROM public.notifications n WHERE n.title = 'terms:required' AND n.read_at IS NULL AND public.terms_pending(n.recipient_id) IS DISTINCT FROM n.body;
  INSERT INTO public.notifications (recipient_id, category, priority, title, body)
  SELECT u.id, 'approvals', 'urgent', 'terms:required', p.version
  FROM auth.users u CROSS JOIN LATERAL (SELECT public.terms_pending(u.id) AS version) p
  WHERE p.version IS NOT NULL AND u.raw_app_meta_data ->> 'role' IS NOT NULL AND u.deleted_at IS NULL
    AND (u.banned_until IS NULL OR u.banned_until <= now())
    AND NOT EXISTS (SELECT 1 FROM public.account_status s WHERE s.user_id = u.id)
    AND NOT EXISTS (SELECT 1 FROM public.notifications n WHERE n.recipient_id = u.id AND n.title = 'terms:required' AND n.body = p.version);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.terms_enforce(p_scope text, p_accounts uuid[] DEFAULT '{}')
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.terms_enforcement SET scope = p_scope, accounts = CASE WHEN p_scope = 'listed' THEN coalesce(p_accounts, '{}') ELSE '{}' END, updated_at = now();
  RETURN public.terms_notify();
END;
$$;

CREATE OR REPLACE FUNCTION public.terms_publish(p_version text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  INSERT INTO public.terms_versions (version) VALUES (p_version);
  RETURN public.terms_notify();
END;
$$;

-- For the page that follows the agreements: every account with what it agreed to. The app decides who counts.
CREATE OR REPLACE FUNCTION public.terms_overview()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'version', public.terms_current(),
    'scope', (SELECT e.scope FROM public.terms_enforcement e),
    'asked', (SELECT cardinality(e.accounts) FROM public.terms_enforcement e),
    'accounts', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
        'id', u.id, 'email', u.email,
        'app_metadata', jsonb_strip_nulls(jsonb_build_object('role', u.raw_app_meta_data -> 'role', 'username', u.raw_app_meta_data -> 'username', 'full_name', u.raw_app_meta_data -> 'full_name')),
        'user_metadata', jsonb_strip_nulls(jsonb_build_object('full_name', u.raw_user_meta_data -> 'full_name')),
        'branch', b.name,
        'closed', u.deleted_at IS NOT NULL OR coalesce(u.banned_until > now(), false) OR EXISTS (SELECT 1 FROM public.account_status s WHERE s.user_id = u.id),
        'accepted_at', a.accepted_at,
        'seen_at', greatest(u.last_sign_in_at, (SELECT max(s.refreshed_at) AT TIME ZONE 'UTC' FROM auth.sessions s WHERE s.user_id = u.id))
      ) ORDER BY u.created_at)
      FROM auth.users u
      LEFT JOIN public.terms_acceptances a ON a.user_id = u.id AND a.version = public.terms_current()
      LEFT JOIN public.branches b ON b.id::text = lower(u.raw_app_meta_data ->> 'branch_id')
    ), '[]'::jsonb));
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY['terms_current()', 'terms_pending(uuid)', 'terms_accept(uuid, text)', 'terms_from_registration(uuid)', 'terms_notify()', 'terms_enforce(text, uuid[])', 'terms_publish(text)', 'terms_overview()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated, service_role', f);
  END LOOP;
  -- Starting, stopping and publishing are not given to the app: no account, whatever its role, can switch the agreement off.
  FOREACH f IN ARRAY ARRAY['terms_pending(uuid)', 'terms_accept(uuid, text)', 'terms_from_registration(uuid)', 'terms_overview()'] LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261230235500', 'terms_acceptance') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- To stop asking at once, without removing anything:  SELECT public.terms_enforce('off');
--
-- Rollback (removes the agreements: save public.terms_acceptances first):
--   BEGIN;
--   CREATE OR REPLACE FUNCTION public.request_app_role() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $f$
--     SELECT nullif(auth.jwt() -> 'app_metadata' ->> 'role', '')
--     WHERE NOT EXISTS (SELECT 1 FROM public.account_status s WHERE s.user_id = auth.uid())
--       AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = auth.uid() AND u.raw_app_meta_data ->> 'role' = auth.jwt() -> 'app_metadata' ->> 'role');
--   $f$;
--   DELETE FROM public.notifications WHERE title = 'terms:required';
--   DROP FUNCTION public.terms_overview(), public.terms_publish(text), public.terms_enforce(text, uuid[]), public.terms_notify(),
--     public.terms_from_registration(uuid), public.terms_accept(uuid, text), public.terms_pending(uuid), public.terms_current();
--   DROP TABLE public.terms_acceptances, public.terms_versions, public.terms_enforcement;
--   DROP FUNCTION public.terms_acceptances_final();
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261230235500';
--   COMMIT;
