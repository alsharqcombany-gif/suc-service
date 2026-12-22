-- Account suspension and deletion (user decisions 2026-12-22, M4).
--
--   * Only the Admin suspends, schedules deletion and restores (checked here too, not only in the app);
--     never their own account, the Developer, or the last active Admin.
--   * Suspension is immediate: the account is banned, its sessions end, and request_app_role() returns
--     nothing for it, so every row rule and database function refuses it at once.
--   * Deletion is scheduled for 30 days later and needs the account's responsibilities reassigned first
--     (branches and vehicles it supervises, open assigned tasks, a trip or task in progress) and its bank
--     account balance at zero. Until then it is restorable; restoring brings back everything (the role,
--     branch and data were never touched).
--   * After 30 days account_purge erases the personal data (the app first removes the profile picture):
--     the sign-in identity, name, phone, ID, address, personal notes, saved items, notifications, tracking
--     state, shifts, bank link and account requests. Business and financial records stay, shown as
--     "Deleted account". The account's history keeps only the states, never personal data.
--
-- Depends on 20261222200000_supervisor_account_inventory (supervisor_wallet_entries, supervisor_bank_links):
-- without it the balance check fails and nothing is scheduled (never skipped).
BEGIN;

-- ── 1. State and history ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.account_status (
  user_id     uuid        PRIMARY KEY REFERENCES auth.users (id) ON DELETE RESTRICT,
  state       text        NOT NULL CHECK (state IN ('suspended', 'pending_deletion', 'deleted')),
  -- The Admin's reason (cleared when the account is erased).
  reason      text        CHECK (reason IS NULL OR char_length(btrim(reason)) BETWEEN 2 AND 1000),
  set_by      uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  set_at      timestamptz NOT NULL DEFAULT now(),
  purge_after timestamptz,
  purged_at   timestamptz,
  CONSTRAINT account_status_shape CHECK (
    CASE state
      WHEN 'suspended' THEN purge_after IS NULL AND purged_at IS NULL AND reason IS NOT NULL
      WHEN 'pending_deletion' THEN purge_after IS NOT NULL AND purged_at IS NULL AND reason IS NOT NULL
      ELSE purged_at IS NOT NULL
    END)
);
CREATE INDEX IF NOT EXISTS account_status_purge_idx ON public.account_status (purge_after) WHERE state = 'pending_deletion';
ALTER TABLE public.account_status ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_status FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.account_status FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.account_status TO service_role;

-- Permanent; the reason is cleared when the account is erased.
CREATE TABLE IF NOT EXISTS public.account_status_events (
  id         bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  action     text        NOT NULL CHECK (action IN ('suspended', 'deletion_scheduled', 'restored', 'purged')),
  actor_id   uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  reason     text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS account_status_events_user_idx ON public.account_status_events (user_id, created_at);
ALTER TABLE public.account_status_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_status_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.account_status_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.account_status_events TO service_role;

-- ── 2. A blocked account has no role in the database ───────────────────────
-- As in 20261205230000, unless the caller is suspended, pending deletion or erased. Row rules call it once
-- per query ((SELECT public.request_app_role())); the lookup is by primary key.
CREATE OR REPLACE FUNCTION public.request_app_role()
RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT nullif(auth.jwt() -> 'app_metadata' ->> 'role', '')
  WHERE NOT EXISTS (SELECT 1 FROM public.account_status s WHERE s.user_id = auth.uid());
$$;
REVOKE ALL ON FUNCTION public.request_app_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_app_role() TO authenticated, service_role;

-- ── 3. Rules ────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.account_require_admin(p_admin uuid)
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM auth.users u WHERE u.id = p_admin AND u.raw_app_meta_data ->> 'role' = 'admin' AND u.deleted_at IS NULL)
     OR EXISTS (SELECT 1 FROM public.account_status s WHERE s.user_id = p_admin) THEN
    RAISE EXCEPTION 'suc:account_forbidden' USING ERRCODE = '42501';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.account_require_admin(uuid) FROM PUBLIC, anon, authenticated;

-- Never the Admin's own account, the Developer, or the last Admin who can still act.
CREATE OR REPLACE FUNCTION public.account_require_target(p_user uuid, p_admin uuid)
RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_role text;
BEGIN
  SELECT u.raw_app_meta_data ->> 'role' INTO v_role FROM auth.users u WHERE u.id = p_user AND u.deleted_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'suc:account_notFound' USING ERRCODE = 'P0001'; END IF;
  IF p_user = p_admin THEN RAISE EXCEPTION 'suc:account_self' USING ERRCODE = 'P0001'; END IF;
  IF v_role = 'developer' THEN RAISE EXCEPTION 'suc:account_protected' USING ERRCODE = 'P0001'; END IF;
  IF v_role = 'admin' AND NOT EXISTS (
    SELECT 1 FROM auth.users u
    WHERE u.raw_app_meta_data ->> 'role' = 'admin' AND u.deleted_at IS NULL AND u.id <> p_user
      AND NOT EXISTS (SELECT 1 FROM public.account_status s WHERE s.user_id = u.id)) THEN
    RAISE EXCEPTION 'suc:account_lastAdmin' USING ERRCODE = 'P0001';
  END IF;
  RETURN v_role;
END;
$$;
REVOKE ALL ON FUNCTION public.account_require_target(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- What the account is still responsible for: deletion waits until each is zero.
CREATE OR REPLACE FUNCTION public.account_responsibilities(p_user uuid)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'branches', (SELECT count(*) FROM public.branches b WHERE b.supervisor_id = p_user),
    'vehicles', (SELECT count(*) FROM public.vehicles v WHERE v.supervisor_id = p_user),
    'tasks', (SELECT count(*) FROM public.assigned_tasks t WHERE (t.assignee_id = p_user OR t.backup_id = p_user) AND t.status <> 'completed'),
    'trips', (SELECT count(*) FROM public.trips t WHERE t.driver_id = p_user AND t.ended_at IS NULL),
    'work', (SELECT count(*) FROM public.worker_work_reports r WHERE r.worker_id = p_user AND r.status = 'in_progress'),
    -- The supervisor bank account: what was received minus what was spent (reversed entries do not count).
    'balance', (SELECT coalesce(sum(CASE e.direction WHEN 'in' THEN e.amount_sar ELSE -e.amount_sar END), 0)
                FROM public.supervisor_wallet_entries e WHERE e.user_id = p_user AND e.reversed_at IS NULL));
$$;
REVOKE ALL ON FUNCTION public.account_responsibilities(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_responsibilities(uuid) TO service_role;

-- Banned for good, every session ended, and told at once (its pages sign it out).
CREATE OR REPLACE FUNCTION public.account_block(p_user uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE auth.users SET banned_until = 'infinity' WHERE id = p_user;
  DELETE FROM auth.refresh_tokens WHERE user_id = p_user::text;
  DELETE FROM auth.sessions WHERE user_id = p_user;
  PERFORM public.live_send('live:user:' || p_user, 'accounts', NULL, NULL);
  PERFORM public.live_send('live:role:admin', 'accounts', NULL, NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.account_block(uuid) FROM PUBLIC, anon, authenticated;

-- ── 4. Admin: suspend, schedule deletion, restore ──────────────────────────
CREATE OR REPLACE FUNCTION public.account_suspend(p_user uuid, p_admin uuid, p_reason text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_reason text := btrim(coalesce(p_reason, ''));
BEGIN
  PERFORM public.account_require_admin(p_admin);
  IF char_length(v_reason) NOT BETWEEN 2 AND 1000 THEN RAISE EXCEPTION 'suc:account_reason' USING ERRCODE = 'P0001'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('suc-account'), hashtext(p_user::text));
  PERFORM public.account_require_target(p_user, p_admin);
  IF EXISTS (SELECT 1 FROM public.account_status s WHERE s.user_id = p_user) THEN
    RAISE EXCEPTION 'suc:account_alreadyBlocked' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.account_status (user_id, state, reason, set_by) VALUES (p_user, 'suspended', v_reason, p_admin);
  INSERT INTO public.account_status_events (user_id, action, actor_id, reason) VALUES (p_user, 'suspended', p_admin, v_reason);
  PERFORM public.account_block(p_user);
END;
$$;
REVOKE ALL ON FUNCTION public.account_suspend(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_suspend(uuid, uuid, text) TO service_role;

-- From active or suspended. Refused while a responsibility is open or the balance is not zero.
CREATE OR REPLACE FUNCTION public.account_schedule_deletion(p_user uuid, p_admin uuid, p_reason text)
RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_reason text := btrim(coalesce(p_reason, ''));
  v_state text;
  v_open jsonb;
  v_after timestamptz := now() + interval '30 days';
BEGIN
  PERFORM public.account_require_admin(p_admin);
  IF char_length(v_reason) NOT BETWEEN 2 AND 1000 THEN RAISE EXCEPTION 'suc:account_reason' USING ERRCODE = 'P0001'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('suc-account'), hashtext(p_user::text));
  PERFORM public.account_require_target(p_user, p_admin);
  SELECT s.state INTO v_state FROM public.account_status s WHERE s.user_id = p_user FOR UPDATE;
  IF v_state IS NOT NULL AND v_state <> 'suspended' THEN
    RAISE EXCEPTION 'suc:account_alreadyBlocked' USING ERRCODE = 'P0001';
  END IF;
  v_open := public.account_responsibilities(p_user);
  IF (v_open ->> 'balance')::numeric <> 0 THEN RAISE EXCEPTION 'suc:account_balance' USING ERRCODE = 'P0001'; END IF;
  IF (v_open ->> 'branches')::int + (v_open ->> 'vehicles')::int + (v_open ->> 'tasks')::int + (v_open ->> 'trips')::int + (v_open ->> 'work')::int > 0 THEN
    RAISE EXCEPTION 'suc:account_responsibilities' USING ERRCODE = 'P0001';
  END IF;
  INSERT INTO public.account_status (user_id, state, reason, set_by, set_at, purge_after)
  VALUES (p_user, 'pending_deletion', v_reason, p_admin, now(), v_after)
  ON CONFLICT (user_id) DO UPDATE SET state = 'pending_deletion', reason = v_reason, set_by = p_admin, set_at = now(), purge_after = v_after;
  INSERT INTO public.account_status_events (user_id, action, actor_id, reason) VALUES (p_user, 'deletion_scheduled', p_admin, v_reason);
  PERFORM public.account_block(p_user);
  RETURN v_after;
END;
$$;
REVOKE ALL ON FUNCTION public.account_schedule_deletion(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_schedule_deletion(uuid, uuid, text) TO service_role;

-- A suspended account, or one awaiting deletion: active again, as it was. An erased account cannot come back.
CREATE OR REPLACE FUNCTION public.account_restore(p_user uuid, p_admin uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_state text;
BEGIN
  PERFORM public.account_require_admin(p_admin);
  PERFORM pg_advisory_xact_lock(hashtext('suc-account'), hashtext(p_user::text));
  SELECT s.state INTO v_state FROM public.account_status s WHERE s.user_id = p_user FOR UPDATE;
  IF v_state IS NULL THEN RAISE EXCEPTION 'suc:account_notBlocked' USING ERRCODE = 'P0001'; END IF;
  IF v_state = 'deleted' THEN RAISE EXCEPTION 'suc:account_deleted' USING ERRCODE = 'P0001'; END IF;
  DELETE FROM public.account_status WHERE user_id = p_user;
  INSERT INTO public.account_status_events (user_id, action, actor_id) VALUES (p_user, 'restored', p_admin);
  UPDATE auth.users SET banned_until = NULL WHERE id = p_user;
  PERFORM public.live_send('live:role:admin', 'accounts', NULL, NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.account_restore(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_restore(uuid, uuid) TO service_role;

-- ── 5. Erasing after 30 days (the daily job) ───────────────────────────────
CREATE OR REPLACE FUNCTION public.account_purge_due(p_limit integer DEFAULT 20)
RETURNS SETOF uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT s.user_id FROM public.account_status s
  WHERE s.state = 'pending_deletion' AND s.purge_after <= now()
  ORDER BY s.purge_after LIMIT least(greatest(coalesce(p_limit, 20), 1), 100);
$$;
REVOKE ALL ON FUNCTION public.account_purge_due(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_purge_due(integer) TO service_role;

-- The personal data of one account whose 30 days have passed. The app removes the profile picture first.
-- Returns false when the account is not due (restored meanwhile, or already erased).
CREATE OR REPLACE FUNCTION public.account_purge(p_user uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_user auth.users;
  v_phones text[];
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('suc-account'), hashtext(p_user::text));
  IF NOT EXISTS (SELECT 1 FROM public.account_status s WHERE s.user_id = p_user AND s.state = 'pending_deletion' AND s.purge_after <= now()) THEN
    RETURN false;
  END IF;
  SELECT * INTO v_user FROM auth.users u WHERE u.id = p_user;
  v_phones := array_remove(ARRAY[v_user.phone, v_user.raw_app_meta_data ->> 'contact_phone', v_user.raw_user_meta_data #>> '{profile,phone}'], NULL);

  -- What the person wrote or kept for themselves, and what was kept about them for the app to work.
  DELETE FROM public.registration_requests r WHERE (v_user.email IS NOT NULL AND lower(r.email) = lower(v_user.email)) OR r.phone = ANY (v_phones);
  DELETE FROM public.registration_handoffs WHERE user_id = p_user;
  DELETE FROM public.personal_notes WHERE author_id = p_user;
  DELETE FROM public.saved_items WHERE user_id = p_user;
  DELETE FROM public.notifications WHERE recipient_id = p_user;
  DELETE FROM public.notification_reads WHERE user_id = p_user;
  DELETE FROM public.notification_item_reads WHERE user_id = p_user;
  DELETE FROM public.notification_item_acks WHERE user_id = p_user;
  DELETE FROM public.notification_counter_marks WHERE user_id = p_user;
  DELETE FROM public.support_ticket_reads WHERE user_id = p_user;
  DELETE FROM public.tracking_state WHERE user_id = p_user;
  DELETE FROM public.person_shifts WHERE user_id = p_user;
  DELETE FROM public.report_downloads WHERE user_id = p_user;
  DELETE FROM public.supervisor_bank_links WHERE user_id = p_user;

  -- The sign-in identity and profile: only the id remains, shown as "Deleted account".
  DELETE FROM auth.identities WHERE user_id = p_user;
  DELETE FROM auth.refresh_tokens WHERE user_id = p_user::text;
  DELETE FROM auth.sessions WHERE user_id = p_user;
  UPDATE auth.users SET
    email = 'deleted+' || p_user || '@deleted.invalid', phone = NULL, encrypted_password = '',
    raw_user_meta_data = '{}'::jsonb,
    raw_app_meta_data = jsonb_build_object('provider', 'email', 'providers', jsonb_build_array('email'), 'deleted', true),
    banned_until = 'infinity', email_change = '', phone_change = '', confirmation_token = '', recovery_token = ''
  WHERE id = p_user;

  UPDATE public.account_status SET state = 'deleted', reason = NULL, purged_at = now() WHERE user_id = p_user;
  UPDATE public.account_status_events SET reason = NULL WHERE user_id = p_user;
  INSERT INTO public.account_status_events (user_id, action) VALUES (p_user, 'purged');
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.account_purge(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_purge(uuid) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (restores every blocked account first; erased accounts stay erased):
-- BEGIN;
-- UPDATE auth.users SET banned_until = NULL WHERE id IN (SELECT user_id FROM public.account_status WHERE state <> 'deleted');
-- CREATE OR REPLACE FUNCTION public.request_app_role() RETURNS text LANGUAGE sql STABLE SET search_path = '' AS $$
--   SELECT nullif(auth.jwt() -> 'app_metadata' ->> 'role', ''); $$;
-- DROP FUNCTION IF EXISTS public.account_purge(uuid), public.account_purge_due(integer), public.account_restore(uuid, uuid),
--   public.account_schedule_deletion(uuid, uuid, text), public.account_suspend(uuid, uuid, text), public.account_block(uuid),
--   public.account_responsibilities(uuid), public.account_require_target(uuid, uuid), public.account_require_admin(uuid);
-- DROP TABLE IF EXISTS public.account_status_events, public.account_status;
-- COMMIT;
