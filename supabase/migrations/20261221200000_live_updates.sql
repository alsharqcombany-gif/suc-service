-- Live updates: tells open pages at once that something changed.
--
-- Requested by the user on 2026-12-21 ("the system should operate in real
-- time"): a message, a notification or any other change must appear to the
-- other person without waiting for the next timed check or a page reload.
--
-- How it works
--   * After a change, a trigger sends a small private Realtime broadcast that
--     names only the AREA that changed ('messages', 'work', 'trips', ...). It
--     carries no ids, names, or text. The browser then reads its data again
--     through the server, which authorizes every read as before.
--   * Topics:
--       live:user:<user id>  the people named on the changed row; only that
--                            account may receive it
--       live:desk            the roles that oversee operations (admin,
--                            followup, supervisor, developer)
--   * Clients can only receive: there is no INSERT policy for these topics.
--   * One signal per area and topic in a transaction, however many rows
--     changed. A failure to signal never blocks the change itself.
--   * GPS tables (location_reports, tracking_state) are left out on purpose:
--     they change every few seconds. The map keeps its own timed refresh.
--
-- Tables stay server-only (RLS forced, no policies); nothing is added to the
-- `supabase_realtime` publication. Tables that do not exist yet are skipped:
-- run this file again after creating them.
--
-- The app works before this migration (timed checks, as today) and the
-- deployed app works after it. Safe to re-run. Rollback: end of file.

BEGIN;

-- ── Sending ─────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.live_signal(p_topic text, p_area text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_key text := p_topic || '=' || p_area || ';';
  -- Signals already sent by this transaction (a transaction-local setting).
  v_sent text := coalesce(current_setting('suc.live_sent', true), '');
BEGIN
  IF strpos(v_sent, v_key) > 0 THEN
    RETURN;
  END IF;
  PERFORM realtime.send(jsonb_build_object('area', p_area), 'changed', p_topic, true);
  PERFORM set_config('suc.live_sent', v_sent || v_key, true);
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'live signal failed: %', SQLSTATE;
END;
$$;
REVOKE ALL ON FUNCTION public.live_signal(text, text) FROM PUBLIC, anon, authenticated;

-- Row trigger. Arguments: the area, whether the desk hears it ('desk' or '-'),
-- then the columns naming the people concerned: an id or an array of ids (a column
-- the row lacks is ignored).
CREATE OR REPLACE FUNCTION public.live_signal_row()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_new jsonb := CASE WHEN TG_OP = 'DELETE' THEN '{}'::jsonb ELSE to_jsonb(NEW) END;
  v_old jsonb := CASE WHEN TG_OP = 'INSERT' THEN '{}'::jsonb ELSE to_jsonb(OLD) END;
  v_person text;
BEGIN
  IF TG_ARGV[1] = 'desk' THEN
    PERFORM public.live_signal('live:desk', TG_ARGV[0]);
  END IF;
  -- Both the previous and the new person (a task moved from one to another).
  FOR i IN 2 .. TG_NARGS - 1 LOOP
    FOR v_person IN
      SELECT DISTINCT p.id
      FROM unnest(ARRAY[v_new -> TG_ARGV[i], v_old -> TG_ARGV[i]]) AS c (value)
      CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(c.value) = 'array' THEN c.value ELSE jsonb_build_array(c.value) END) AS p (id)
      WHERE p.id IS NOT NULL
    LOOP
      PERFORM public.live_signal('live:user:' || v_person, TG_ARGV[0]);
    END LOOP;
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'live signal failed: %', SQLSTATE;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.live_signal_row() FROM PUBLIC, anon, authenticated;

-- A new message, or a conversation read: both people of the conversation
-- (the sender's own other devices and the read ticks included).
CREATE OR REPLACE FUNCTION public.live_signal_conversation()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_person uuid;
BEGIN
  FOR v_person IN SELECT p.user_id FROM public.conversation_participants p WHERE p.conversation_id = NEW.conversation_id LOOP
    PERFORM public.live_signal('live:user:' || v_person::text, 'messages');
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'live signal failed: %', SQLSTATE;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.live_signal_conversation() FROM PUBLIC, anon, authenticated;

-- A reply or status line in a support ticket: the desk and the ticket's owner.
CREATE OR REPLACE FUNCTION public.live_signal_ticket_message()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_owner uuid;
BEGIN
  PERFORM public.live_signal('live:desk', 'support');
  SELECT t.created_by INTO v_owner FROM public.support_tickets t WHERE t.id = NEW.ticket_id;
  IF v_owner IS NOT NULL THEN
    PERFORM public.live_signal('live:user:' || v_owner::text, 'support');
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'live signal failed: %', SQLSTATE;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.live_signal_ticket_message() FROM PUBLIC, anon, authenticated;

-- ── Triggers ────────────────────────────────────────────────────────────────
CREATE OR REPLACE TRIGGER live_signal_insert AFTER INSERT ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.live_signal_conversation();
CREATE OR REPLACE TRIGGER live_signal_update AFTER UPDATE OF last_read_at ON public.conversation_participants
  FOR EACH ROW WHEN (OLD.last_read_at IS DISTINCT FROM NEW.last_read_at) EXECUTE FUNCTION public.live_signal_conversation();
CREATE OR REPLACE TRIGGER live_signal_insert AFTER INSERT ON public.support_ticket_messages
  FOR EACH ROW EXECUTE FUNCTION public.live_signal_ticket_message();

DO $$
DECLARE
  v record;
  v_args text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    -- table                    area             desk    people named on the row
    ('notifications',           'notifications', '-',    ARRAY['recipient_id']),
    ('notification_item_acks',  'notifications', '-',    ARRAY['user_id']),
    ('worker_work_reports',     'work',          'desk', ARRAY['worker_id', 'participant_ids']),
    ('work_task_holds',         'work',          'desk', ARRAY['worker_id']),
    ('assigned_tasks',          'tasks',         'desk', ARRAY['assignee_id', 'backup_id', 'created_by', 'accepted_by', 'started_by']),
    ('assigned_task_offers',    'tasks',         'desk', ARRAY['user_id']),
    ('trips',                   'trips',         'desk', ARRAY['driver_id']),
    ('maintenance_cards',       'fleet',         'desk', ARRAY[]::text[]),
    ('maintenance_card_events', 'fleet',         'desk', ARRAY[]::text[]),
    ('maintenance_tasks',       'fleet',         'desk', ARRAY[]::text[]),
    ('maintenance_centers',     'fleet',         'desk', ARRAY[]::text[]),
    ('vehicles',                'fleet',         'desk', ARRAY[]::text[]),
    ('delays',                  'delays',        'desk', ARRAY['responsible_id']),
    ('card_extension_requests', 'delays',        'desk', ARRAY['requested_by']),
    ('support_tickets',         'support',       'desk', ARRAY['created_by', 'assigned_to']),
    ('registration_requests',   'accounts',      'desk', ARRAY[]::text[]),
    ('person_shifts',           'people',        'desk', ARRAY['user_id']),
    ('vault_transactions',      'vault',         'desk', ARRAY[]::text[])
  ) AS t (tbl, area, desk, people)
  LOOP
    IF to_regclass('public.' || v.tbl) IS NULL THEN
      RAISE NOTICE 'live updates: table % does not exist, skipped', v.tbl;
      CONTINUE;
    END IF;
    SELECT string_agg(quote_literal(a), ', ' ORDER BY n) INTO v_args
    FROM unnest(ARRAY[v.area, v.desk] || v.people) WITH ORDINALITY AS a (a, n);
    EXECUTE format('CREATE OR REPLACE TRIGGER live_signal_insert AFTER INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.live_signal_row(%s)', v.tbl, v_args);
    EXECUTE format('CREATE OR REPLACE TRIGGER live_signal_delete AFTER DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.live_signal_row(%s)', v.tbl, v_args);
    -- An update that changes nothing sends nothing.
    EXECUTE format('CREATE OR REPLACE TRIGGER live_signal_update AFTER UPDATE ON public.%I FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION public.live_signal_row(%s)', v.tbl, v_args);
  END LOOP;
END;
$$;

-- ── Receiving ───────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.live_can_receive(p_topic text)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(
    auth.uid() IS NOT NULL
    AND (SELECT public.request_app_role()) IS NOT NULL
    AND (
      p_topic = 'live:user:' || auth.uid()::text
      OR (p_topic = 'live:desk' AND (SELECT public.request_app_role()) IN ('admin', 'followup', 'supervisor', 'developer'))
    ), false);
$$;
REVOKE ALL ON FUNCTION public.live_can_receive(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.live_can_receive(text) TO authenticated;

DROP POLICY IF EXISTS live_updates_receive ON realtime.messages;
CREATE POLICY live_updates_receive ON realtime.messages
  FOR SELECT TO authenticated
  USING (
    realtime.messages.extension = 'broadcast'
    AND (SELECT public.live_can_receive((SELECT realtime.topic())))
  );

COMMIT;

-- Rollback (no data is lost; the app returns to its timed checks):
--   BEGIN;
--   DROP POLICY live_updates_receive ON realtime.messages;
--   DROP FUNCTION public.live_can_receive(text);
--   DROP FUNCTION public.live_signal_row() CASCADE;             -- drops its triggers
--   DROP FUNCTION public.live_signal_conversation() CASCADE;    -- drops its triggers
--   DROP FUNCTION public.live_signal_ticket_message() CASCADE;  -- drops its trigger
--   DROP FUNCTION public.live_signal(text, text);
--   COMMIT;
