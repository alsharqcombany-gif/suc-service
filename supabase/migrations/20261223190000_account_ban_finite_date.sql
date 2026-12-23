-- Blocked accounts: a far, finite ban date instead of 'infinity' (found by UI test, 2026-12-23).
--
-- Supabase Auth cannot read an account whose banned_until is 'infinity': getUserById fails, so the Admin's page of a
-- suspended (or pending deletion) person did not open and they could not be restored from it. The ban is the same
-- otherwise. account_block and account_purge are those of 20261223120000 with only that date changed.
-- Safe to re-run. Rollback: re-create both functions from 20261223120000 (brings the fault back).

BEGIN;

CREATE OR REPLACE FUNCTION public.account_block(p_user uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE auth.users SET banned_until = '2999-12-31 00:00:00+00' WHERE id = p_user;
  DELETE FROM auth.refresh_tokens WHERE user_id = p_user::text;
  DELETE FROM auth.sessions WHERE user_id = p_user;
  PERFORM public.live_send('live:user:' || p_user, 'accounts', NULL, NULL);
  PERFORM public.live_send('live:role:admin', 'accounts', NULL, NULL);
END;
$$;
REVOKE ALL ON FUNCTION public.account_block(uuid) FROM PUBLIC, anon, authenticated;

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
    banned_until = '2999-12-31 00:00:00+00', email_change = '', phone_change = '', confirmation_token = '', recovery_token = ''
  WHERE id = p_user;

  UPDATE public.account_status SET state = 'deleted', reason = NULL, purged_at = now() WHERE user_id = p_user;
  UPDATE public.account_status_events SET reason = NULL WHERE user_id = p_user;
  INSERT INTO public.account_status_events (user_id, action) VALUES (p_user, 'purged');
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.account_purge(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_purge(uuid) TO service_role;

UPDATE auth.users SET banned_until = '2999-12-31 00:00:00+00' WHERE banned_until = 'infinity';

COMMIT;
