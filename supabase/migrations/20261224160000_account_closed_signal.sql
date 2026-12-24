-- Suspending or closing an account clears the pages it left open (QA audit 2026-12-24). The sessions were already
-- revoked and every request refused; only an untouched open page kept showing what it had loaded.
--
-- One signal on the person's own channel (area "accounts", no names or reasons); their pages render again and are
-- sent to sign-in. Nothing else is written. The app version before this one ignores the signal.

BEGIN;

CREATE OR REPLACE FUNCTION public.live_signal_account_status()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM public.live_send('live:user:' || NEW.user_id, 'accounts', NULL, NULL);
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'live signal failed: %', SQLSTATE;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.live_signal_account_status() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS live_signal_account_status ON public.account_status;
CREATE TRIGGER live_signal_account_status AFTER INSERT OR UPDATE OF state ON public.account_status
  FOR EACH ROW EXECUTE FUNCTION public.live_signal_account_status();

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261224160000', 'account_closed_signal') ON CONFLICT DO NOTHING;

COMMIT;

-- Rollback:
--   BEGIN;
--   DROP TRIGGER live_signal_account_status ON public.account_status;
--   DROP FUNCTION public.live_signal_account_status();
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261224160000';
--   COMMIT;
