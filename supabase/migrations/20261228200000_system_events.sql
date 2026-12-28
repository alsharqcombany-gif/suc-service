-- The Developer's notifications: problems of the system itself and the important things that happened to it
-- (user request 2026-12-28). Never the daily work: no trips, vehicles, tasks or delays.
--
-- 1. public.system_events: one row per problem or happening. A problem stays open until it is solved; while open it
--    is one row, however often it is seen.
-- 2. public.system_watch: one row. When the app last checked, when the database last beat, what was seen once and is
--    waiting for a second look, and up to when the Developer has read (there is exactly one Developer account).
-- 3. record_system_checks(): the app's health checks (their limits stay in one place, features/developer/health.ts).
--    record_page_error(): a page or a request of the app that failed.
-- 4. system_beat(), every 5 minutes: notices that the server stopped or restarted, repeated sign-in attempts the app
--    blocked, closes page errors that did not come back for a day and removes what was solved over 90 days ago.
--
-- Additive only: no existing table or data is changed.

BEGIN;

CREATE TABLE public.system_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('check', 'page_error', 'sign_in_blocked', 'stopped', 'restarted', 'jobs_paused')),
  -- The check's key, or the page's route; empty for the others.
  subject text NOT NULL DEFAULT '' CHECK (char_length(subject) <= 200),
  level text NOT NULL CHECK (level IN ('critical', 'warning', 'info')),
  opened_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  -- When the Developer was (last) to be told: opened, came back, or became worse.
  noticed_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  times integer NOT NULL DEFAULT 1 CHECK (times > 0),
  details jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (pg_column_size(details) <= 8192)
);
CREATE UNIQUE INDEX system_events_open_key ON public.system_events (kind, subject) WHERE resolved_at IS NULL;
CREATE INDEX system_events_noticed_idx ON public.system_events (noticed_at DESC);
CREATE INDEX system_events_resolved_idx ON public.system_events (resolved_at DESC) WHERE resolved_at IS NOT NULL;

CREATE TABLE public.system_watch (
  only_row boolean PRIMARY KEY DEFAULT true CHECK (only_row),
  claimed_at timestamptz,
  checked_at timestamptz,
  beat_at timestamptz NOT NULL DEFAULT now(),
  seen_at timestamptz NOT NULL DEFAULT '-infinity',
  waiting jsonb NOT NULL DEFAULT '{}'::jsonb
);
INSERT INTO public.system_watch (only_row) VALUES (true);

ALTER TABLE public.system_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_events FORCE ROW LEVEL SECURITY;
ALTER TABLE public.system_watch ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_watch FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.system_events, public.system_watch FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON public.system_events, public.system_watch TO service_role;

-- The Developer's open page and sidebar count: told at once, without saying what.
CREATE FUNCTION public.system_events_signal()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  PERFORM public.live_send('live:role:developer', 'system', NULL, NULL);
  RETURN NULL;
END;
$$;
CREATE TRIGGER system_events_told AFTER INSERT ON public.system_events
  FOR EACH ROW EXECUTE FUNCTION public.system_events_signal();
CREATE TRIGGER system_events_changed AFTER UPDATE ON public.system_events
  FOR EACH ROW WHEN (OLD.noticed_at IS DISTINCT FROM NEW.noticed_at OR OLD.resolved_at IS DISTINCT FROM NEW.resolved_at)
  EXECUTE FUNCTION public.system_events_signal();

-- One check of the system every `p_seconds`, whoever asks first.
CREATE FUNCTION public.claim_system_check(p_seconds integer)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  UPDATE public.system_watch SET claimed_at = now()
  WHERE claimed_at IS NULL OR claimed_at <= now() - make_interval(secs => greatest(p_seconds, 1));
  RETURN FOUND;
END;
$$;

-- `p_checks`: [{subject, level, wait, details}]. level null: the check is well, so its problem is solved. wait: a
-- figure that jumps for a moment; it is told only when a later check (1 to 20 minutes after) finds it again.
-- A check that could not be made is not sent: it neither opens nor solves anything.
CREATE FUNCTION public.record_system_checks(p_checks jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_before jsonb;
  v_waiting jsonb := '{}'::jsonb;
  v_first timestamptz;
  v_event public.system_events%ROWTYPE;
  v_found boolean;
  c record;
BEGIN
  -- Two servers checking at the same time take turns.
  SELECT waiting INTO v_before FROM public.system_watch FOR UPDATE;
  FOR c IN
    SELECT x.subject, x.level, coalesce(x.wait, false) AS wait, coalesce(x.details, '{}'::jsonb) AS details
    FROM jsonb_to_recordset(p_checks) AS x (subject text, level text, wait boolean, details jsonb)
  LOOP
    -- The open problem, or one solved within the last hour: it came back, so it is the same one.
    SELECT * INTO v_event FROM public.system_events e
    WHERE e.kind = 'check' AND e.subject = c.subject AND (e.resolved_at IS NULL OR e.resolved_at > now() - interval '1 hour')
    ORDER BY (e.resolved_at IS NULL) DESC, e.opened_at DESC LIMIT 1;
    v_found := FOUND;

    IF c.level IS NULL THEN
      IF v_found AND v_event.resolved_at IS NULL THEN
        UPDATE public.system_events SET resolved_at = now() WHERE id = v_event.id;
      END IF;
      CONTINUE;
    END IF;

    IF v_found AND v_event.resolved_at IS NULL THEN
      UPDATE public.system_events
      SET last_seen_at = now(), level = c.level, details = c.details,
          noticed_at = CASE WHEN c.level = 'critical' AND v_event.level <> 'critical' AND v_event.noticed_at < now() - interval '1 hour' THEN now() ELSE noticed_at END
      WHERE id = v_event.id;
      CONTINUE;
    END IF;

    IF c.wait THEN
      v_first := (v_before ->> c.subject)::timestamptz;
      IF v_first IS NULL OR v_first < now() - interval '20 minutes' THEN
        v_waiting := v_waiting || jsonb_build_object(c.subject, now());
        CONTINUE;
      ELSIF v_first > now() - interval '1 minute' THEN
        v_waiting := v_waiting || jsonb_build_object(c.subject, v_first);
        CONTINUE;
      END IF;
    END IF;

    IF v_found THEN
      UPDATE public.system_events
      SET resolved_at = NULL, times = times + 1, last_seen_at = now(), noticed_at = now(), level = c.level, details = c.details
      WHERE id = v_event.id;
    ELSE
      INSERT INTO public.system_events (kind, subject, level, details) VALUES ('check', c.subject, c.level, c.details);
    END IF;
  END LOOP;
  UPDATE public.system_watch SET waiting = v_waiting, checked_at = now();
END;
$$;

-- `p_route` is the page's pattern (/[locale]/trips), never an address with a person's or a record's id in it.
CREATE FUNCTION public.record_page_error(p_route text, p_details jsonb)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.system_events AS e (kind, subject, level, details)
  VALUES ('page_error', left(coalesce(p_route, ''), 200), 'warning', coalesce(p_details, '{}'::jsonb))
  ON CONFLICT (kind, subject) WHERE resolved_at IS NULL
  DO UPDATE SET times = e.times + 1, last_seen_at = now(), details = excluded.details;
$$;

CREATE FUNCTION public.system_events_unseen()
RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT count(*)::integer FROM public.system_events e WHERE e.noticed_at > (SELECT w.seen_at FROM public.system_watch w);
$$;

-- `p_through`: the newest notice that was on the screen, so one that arrives meanwhile stays new.
CREATE FUNCTION public.mark_system_events_seen(p_through timestamptz)
RETURNS void
LANGUAGE sql SECURITY DEFINER SET search_path = '' AS $$
  UPDATE public.system_watch SET seen_at = least(p_through, now()) WHERE seen_at < least(p_through, now());
$$;

CREATE FUNCTION public.system_beat()
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_last timestamptz;
  v_started timestamptz := pg_postmaster_start_time();
  v_attempts integer;
  v_since timestamptz;
BEGIN
  SELECT beat_at INTO v_last FROM public.system_watch FOR UPDATE;
  IF v_started > v_last AND now() - v_last > interval '15 minutes' THEN
    INSERT INTO public.system_events (kind, level, opened_at, resolved_at) VALUES ('stopped', 'critical', v_last, v_started);
  ELSIF v_started > v_last THEN
    INSERT INTO public.system_events (kind, level, opened_at, resolved_at) VALUES ('restarted', 'info', v_started, v_started);
  ELSIF now() - v_last > interval '15 minutes' THEN
    -- The server was up, but its automatic jobs did not run: no delay alerts in that time.
    INSERT INTO public.system_events (kind, level, opened_at, resolved_at) VALUES ('jobs_paused', 'critical', v_last, now());
  END IF;

  -- Sign-in attempts the app itself refused as too many (its own limit), until an hour passes without one.
  SELECT coalesce(min(e.opened_at), now()) - interval '1 hour' INTO v_since
  FROM public.system_events e WHERE e.kind = 'sign_in_blocked' AND e.resolved_at IS NULL;
  SELECT count(*) INTO v_attempts
  FROM public.audit_events a WHERE a.action = 'auth.login.failed' AND a.failure_reason = 'rate_limited' AND a.occurred_at > now() - interval '1 hour';
  IF v_attempts > 0 THEN
    SELECT count(*) INTO v_attempts
    FROM public.audit_events a WHERE a.action = 'auth.login.failed' AND a.failure_reason = 'rate_limited' AND a.occurred_at > v_since;
    INSERT INTO public.system_events (kind, level, details) VALUES ('sign_in_blocked', 'warning', jsonb_build_object('attempts', v_attempts))
    ON CONFLICT (kind, subject) WHERE resolved_at IS NULL DO UPDATE SET last_seen_at = now(), details = excluded.details;
  ELSE
    UPDATE public.system_events SET resolved_at = now() WHERE kind = 'sign_in_blocked' AND resolved_at IS NULL;
  END IF;

  UPDATE public.system_events SET resolved_at = now()
  WHERE kind = 'page_error' AND resolved_at IS NULL AND last_seen_at < now() - interval '24 hours';
  DELETE FROM public.system_events WHERE resolved_at < now() - interval '90 days';
  UPDATE public.system_watch SET beat_at = now();
END;
$$;

REVOKE ALL ON FUNCTION public.system_events_signal() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.system_beat() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_system_check(integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_system_checks(jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_page_error(text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.system_events_unseen() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_system_events_seen(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_system_check(integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_system_checks(jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_page_error(text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.system_events_unseen() TO service_role;
GRANT EXECUTE ON FUNCTION public.mark_system_events_seen(timestamptz) TO service_role;

SELECT cron.schedule('suc-system-beat', '*/5 * * * *', 'SELECT public.system_beat()');

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261228200000', 'system_events') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback:
--   BEGIN;
--   SELECT cron.unschedule('suc-system-beat');
--   DROP FUNCTION public.system_beat();
--   DROP FUNCTION public.mark_system_events_seen(timestamptz);
--   DROP FUNCTION public.system_events_unseen();
--   DROP FUNCTION public.record_page_error(text, jsonb);
--   DROP FUNCTION public.record_system_checks(jsonb);
--   DROP FUNCTION public.claim_system_check(integer);
--   DROP TABLE public.system_events, public.system_watch;
--   DROP FUNCTION public.system_events_signal();
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261228200000';
--   COMMIT;
