-- Live updates, second version: each signal goes only to those it concerns.
--
-- Requested by the user on 2026-12-21 (performance and architecture review).
-- 20261221200000 sent every change of every branch to one topic, 'live:desk',
-- shared by all overseeing roles, so each change made every open Admin,
-- Follow-up, Supervisor and Developer page read its data again, and a
-- Supervisor heard that something had changed in other branches.
--
-- Now
--   * Topics: live:user:<id>        the people named on the changed row
--             live:role:<role>      the roles whose pages show the area
--             live:branch:<id>      Supervisors of that branch (vehicles,
--                                   maintenance cards, delays)
--     'live:desk' is gone.
--   * A signal names the area and the ids of the records concerned (never
--     names, text, amounts or states), so a page about one record ignores the
--     others. Role topics exist only for roles that see every branch; a branch
--     topic only carries records of that branch; a chat signal reaches only the
--     two people of the conversation.
--   * A signal has an id: the browser never handles the same one twice.
--   * Bulk changes: after 5 records of an area in one transaction, one signal
--     without ids stands for the rest.
--   * live_missed: what a returning or reconnecting page missed, in one query.
--   * Chat: admin_communication_thread_since returns only the new messages (not
--     the last 200 again), and admin_communication_contact one contact.
--
-- Triggers only send broadcasts (rows of realtime.messages, dropped by Supabase
-- after three days); they never write to application tables, so they cannot
-- recurse. A failure to signal never blocks the change. Reads and who may do
-- what are unchanged.
--
-- Requires 20261221180000 and 20261221200000. Safe to re-run. The app version
-- before this migration falls back to its timers after it, and the new version
-- does so before it: apply it together with the deployment.
-- Rollback: end of file.

BEGIN;

-- ── Sending ─────────────────────────────────────────────────────────────────
-- p_key identifies the record: one signal per topic, area and record in a transaction.
CREATE OR REPLACE FUNCTION public.live_send(p_topic text, p_area text, p_key text, p_detail jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_group text := '|' || p_topic || '=' || p_area || '=';
  v_key text := v_group || coalesce(p_key, '') || '|';
  -- Signals already sent by this transaction (a transaction-local setting).
  v_sent text := coalesce(current_setting('suc.live_sent', true), '');
  v_count integer;
  v_detail jsonb := coalesce(p_detail, '{}'::jsonb);
BEGIN
  IF strpos(v_sent, v_key) > 0 OR strpos(v_sent, v_group || '*|') > 0 THEN
    RETURN;
  END IF;
  v_count := (length(v_sent) - length(replace(v_sent, v_group, ''))) / length(v_group);
  IF v_count >= 5 THEN
    v_key := v_group || '*|';
    v_detail := '{}'::jsonb;
  END IF;
  PERFORM realtime.send(v_detail || jsonb_build_object('area', p_area, 'id', gen_random_uuid()), 'changed', p_topic, true);
  PERFORM set_config('suc.live_sent', v_sent || v_key, true);
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'live signal failed: %', SQLSTATE;
END;
$$;
REVOKE ALL ON FUNCTION public.live_send(text, text, text, jsonb) FROM PUBLIC, anon, authenticated;

-- Row trigger. Arguments:
--   0 area   1 roles that hear it ('admin,followup')   2 'branch' when the Supervisors of the row's branch do
--   3.. columns naming the people concerned (an id or an array of ids; a missing column is ignored)
CREATE OR REPLACE FUNCTION public.live_signal_row()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_new jsonb := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END;
  v_old jsonb := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END;
  v_row jsonb := coalesce(v_new, v_old);
  v_card uuid := CASE WHEN TG_TABLE_NAME = 'maintenance_cards' THEN v_row ->> 'id' ELSE coalesce(v_row ->> 'card_id', v_row ->> 'maintenance_card_id') END;
  v_vehicle uuid := CASE WHEN TG_TABLE_NAME = 'vehicles' THEN v_row ->> 'id' ELSE v_row ->> 'vehicle_id' END;
  v_branch uuid := v_row ->> 'branch_id';
  v_center uuid := CASE WHEN TG_TABLE_NAME = 'maintenance_centers' THEN v_row ->> 'id' ELSE v_row ->> 'maintenance_center_id' END;
  v_person uuid := coalesce(v_row ->> 'driver_id', v_row ->> 'worker_id', v_row ->> 'responsible_id', v_row ->> 'user_id');
  v_detail jsonb;
  v_key text;
  v_to text;
BEGIN
  -- A save that changed nothing (only the automatic time of change) is not news.
  IF TG_OP = 'UPDATE' AND v_new - 'updated_at' = v_old - 'updated_at' THEN
    RETURN NULL;
  END IF;
  -- Lines of a card (events, checklist, extension requests) carry its id only.
  IF v_card IS NOT NULL AND v_branch IS NULL AND TG_TABLE_NAME <> 'maintenance_cards' AND TG_ARGV[2] = 'branch' THEN
    SELECT c.vehicle_id, c.branch_id, c.maintenance_center_id INTO v_vehicle, v_branch, v_center FROM public.maintenance_cards c WHERE c.id = v_card;
  END IF;
  v_detail := jsonb_strip_nulls(jsonb_build_object('branch', v_branch, 'refs', to_jsonb(array_remove(ARRAY[v_card, v_vehicle, v_center, v_person], NULL))));
  v_key := coalesce(v_vehicle, v_card, v_center, (v_row ->> 'id')::uuid, v_person)::text;

  FOR v_to IN SELECT r FROM unnest(string_to_array(nullif(TG_ARGV[1], ''), ',')) AS r LOOP
    PERFORM public.live_send('live:role:' || v_to, TG_ARGV[0], v_key, v_detail);
  END LOOP;
  IF TG_ARGV[2] = 'branch' THEN
    -- A record moved between branches: each branch hears only that something changed there.
    FOR v_to IN SELECT DISTINCT b FROM unnest(ARRAY[v_branch::text, v_old ->> 'branch_id']) AS b WHERE b IS NOT NULL LOOP
      PERFORM public.live_send('live:branch:' || v_to, TG_ARGV[0], v_key,
        CASE WHEN v_to = v_branch::text THEN v_detail ELSE '{}'::jsonb END);
    END LOOP;
  END IF;
  FOR i IN 3 .. TG_NARGS - 1 LOOP
    FOR v_to IN
      SELECT DISTINCT p.id
      FROM unnest(ARRAY[v_new -> TG_ARGV[i], v_old -> TG_ARGV[i]]) AS c (value)
      CROSS JOIN LATERAL jsonb_array_elements_text(CASE WHEN jsonb_typeof(c.value) = 'array' THEN c.value ELSE jsonb_build_array(c.value) END) AS p (id)
      WHERE p.id IS NOT NULL
    LOOP
      -- One per area: their pages show their own records together.
      PERFORM public.live_send('live:user:' || v_to, TG_ARGV[0], NULL, NULL);
    END LOOP;
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'live signal failed: %', SQLSTATE;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.live_signal_row() FROM PUBLIC, anon, authenticated;

-- Chat: the two people of the conversation, each told who the other one is.
--   event 'new':  by (sender), message (its id)
--   event 'read': by (reader), at (everything up to then is read), so ticks need no query
CREATE OR REPLACE FUNCTION public.live_signal_conversation()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_row jsonb := to_jsonb(NEW);
  v_detail jsonb;
  v_key text;
  v_people uuid[];
  v_person uuid;
BEGIN
  IF TG_TABLE_NAME = 'messages' THEN
    v_detail := jsonb_build_object('event', 'new', 'by', v_row -> 'sender_id', 'message', v_row -> 'id');
    v_key := v_row ->> 'id';
  ELSE
    v_detail := jsonb_build_object('event', 'read', 'by', v_row -> 'user_id', 'at', v_row -> 'last_read_at');
    v_key := 'read:' || NEW.conversation_id::text;
  END IF;
  SELECT array_agg(p.user_id) INTO v_people FROM public.conversation_participants p WHERE p.conversation_id = NEW.conversation_id;
  FOREACH v_person IN ARRAY coalesce(v_people, '{}') LOOP
    PERFORM public.live_send('live:user:' || v_person::text, 'messages', v_key,
      v_detail || jsonb_build_object('with', (SELECT o FROM unnest(v_people) AS o WHERE o <> v_person LIMIT 1)));
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'live signal failed: %', SQLSTATE;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.live_signal_conversation() FROM PUBLIC, anon, authenticated;

-- A line in a support ticket: the support desk (Developer) and the ticket's owner.
CREATE OR REPLACE FUNCTION public.live_signal_ticket_message()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_owner uuid;
BEGIN
  PERFORM public.live_send('live:role:developer', 'support', NEW.ticket_id::text, jsonb_build_object('refs', jsonb_build_array(NEW.ticket_id)));
  SELECT t.created_by INTO v_owner FROM public.support_tickets t WHERE t.id = NEW.ticket_id;
  IF v_owner IS NOT NULL THEN
    PERFORM public.live_send('live:user:' || v_owner::text, 'support', NULL, NULL);
  END IF;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'live signal failed: %', SQLSTATE;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.live_signal_ticket_message() FROM PUBLIC, anon, authenticated;

-- ── Triggers ────────────────────────────────────────────────────────────────
DO $$
DECLARE
  v record;
  v_args text;
BEGIN
  FOR v IN SELECT * FROM (VALUES
    -- table                    area             roles             branch    people named on the row
    ('notifications',           'notifications', '',               '-',      ARRAY['recipient_id']),
    ('notification_item_acks',  'acks',          '',               '-',      ARRAY['user_id']),
    ('worker_work_reports',     'work',          'admin,followup', '-',      ARRAY['worker_id', 'participant_ids']),
    ('work_task_holds',         'holds',         'admin,followup', '-',      ARRAY['worker_id']),
    ('assigned_tasks',          'tasks',         'admin',          '-',      ARRAY['assignee_id', 'backup_id', 'created_by', 'accepted_by', 'started_by']),
    ('assigned_task_offers',    'tasks',         '',               '-',      ARRAY['user_id']),
    ('trips',                   'trips',         'admin,followup', '-',      ARRAY['driver_id']),
    ('maintenance_cards',       'fleet',         'admin,followup', 'branch', ARRAY[]::text[]),
    ('maintenance_card_events', 'fleet',         'admin,followup', 'branch', ARRAY[]::text[]),
    ('maintenance_tasks',       'fleet',         'admin,followup', 'branch', ARRAY[]::text[]),
    ('maintenance_centers',     'fleet',         'admin,followup', 'branch', ARRAY[]::text[]),
    ('vehicles',                'fleet',         'admin,followup', 'branch', ARRAY[]::text[]),
    ('delays',                  'delays',        'admin,followup', 'branch', ARRAY['responsible_id']),
    ('card_extension_requests', 'delays',        'admin,followup', 'branch', ARRAY['requested_by']),
    ('support_tickets',         'support',       'developer',      '-',      ARRAY['created_by', 'assigned_to']),
    ('registration_requests',   'accounts',      'admin,developer', '-',     ARRAY[]::text[]),
    ('person_shifts',           'people',        'admin',          '-',      ARRAY['user_id']),
    ('vault_transactions',      'vault',         'admin',          '-',      ARRAY[]::text[])
  ) AS t (tbl, area, roles, branch, people)
  LOOP
    IF to_regclass('public.' || v.tbl) IS NULL THEN
      RAISE NOTICE 'live updates: table % does not exist, skipped', v.tbl;
      CONTINUE;
    END IF;
    SELECT string_agg(quote_literal(a), ', ' ORDER BY n) INTO v_args
    FROM unnest(ARRAY[v.area, v.roles, v.branch] || v.people) WITH ORDINALITY AS a (a, n);
    EXECUTE format('CREATE OR REPLACE TRIGGER live_signal_insert AFTER INSERT ON public.%I FOR EACH ROW EXECUTE FUNCTION public.live_signal_row(%s)', v.tbl, v_args);
    EXECUTE format('CREATE OR REPLACE TRIGGER live_signal_delete AFTER DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.live_signal_row(%s)', v.tbl, v_args);
    -- An update that changes nothing sends nothing.
    EXECUTE format('CREATE OR REPLACE TRIGGER live_signal_update AFTER UPDATE ON public.%I FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION public.live_signal_row(%s)', v.tbl, v_args);
  END LOOP;
END;
$$;
-- (messages, conversation_participants and support_ticket_messages keep their triggers from 20261221200000.)
DROP FUNCTION IF EXISTS public.live_signal(text, text);

-- ── Receiving ───────────────────────────────────────────────────────────────
-- The topics of the signed-in account, from its verified token: its own, its
-- role's, and its server-held branch for a Supervisor. The Developer opens every
-- dashboard, so it also hears what those roles hear.
CREATE OR REPLACE FUNCTION public.live_topics()
RETURNS text[]
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT CASE WHEN me.id IS NULL OR me.role IS NULL THEN '{}'::text[] ELSE
    ARRAY['live:user:' || me.id::text]
    || CASE me.role
         WHEN 'admin' THEN ARRAY['live:role:admin']
         WHEN 'followup' THEN ARRAY['live:role:followup']
         WHEN 'developer' THEN ARRAY['live:role:developer', 'live:role:admin', 'live:role:followup']
         WHEN 'supervisor' THEN CASE WHEN me.branch IS NULL THEN '{}'::text[] ELSE ARRAY['live:branch:' || lower(me.branch)] END
         ELSE '{}'::text[]
       END
  END
  FROM (SELECT auth.uid() AS id, public.request_app_role() AS role, nullif(auth.jwt() -> 'app_metadata' ->> 'branch_id', '') AS branch) me;
$$;
REVOKE ALL ON FUNCTION public.live_topics() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.live_topics() TO authenticated;

-- Used by the policy `live_updates_receive` on realtime.messages (unchanged; checked when a channel is joined).
CREATE OR REPLACE FUNCTION public.live_can_receive(p_topic text)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT coalesce(p_topic = ANY ((SELECT public.live_topics())::text[]), false);
$$;
REVOKE ALL ON FUNCTION public.live_can_receive(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.live_can_receive(text) TO authenticated;

-- The caller's own signals of the last p_ago_ms milliseconds (an age, so a wrong
-- device clock does not matter), oldest first. NULL: too long ago or too many;
-- the page then reads everything again.
CREATE OR REPLACE FUNCTION public.live_missed(p_ago_ms bigint)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_topics text[] := public.live_topics();
  v_result jsonb;
BEGIN
  IF cardinality(v_topics) = 0 THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_ago_ms IS NULL OR p_ago_ms < 0 OR p_ago_ms > 600000 THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('topic', s.topic, 'payload', s.payload) ORDER BY s.inserted_at), '[]'::jsonb) INTO v_result
  FROM (
    SELECT m.topic, m.payload, m.inserted_at
    FROM realtime.messages m
    WHERE m.topic = ANY (v_topics) AND m.extension = 'broadcast' AND m.private IS TRUE AND m.event = 'changed'
      AND m.inserted_at >= (now() AT TIME ZONE 'UTC') - make_interval(secs => p_ago_ms / 1000.0)
    ORDER BY m.inserted_at DESC
    LIMIT 41
  ) s;
  RETURN CASE WHEN jsonb_array_length(v_result) > 40 THEN NULL ELSE v_result END;
END;
$$;
REVOKE ALL ON FUNCTION public.live_missed(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.live_missed(bigint) TO authenticated;

-- ── Chat: only what is new ──────────────────────────────────────────────────
-- Same checks and columns as admin_communication_messages. 30 seconds of overlap:
-- a message whose transaction started earlier may become visible later.
CREATE OR REPLACE FUNCTION public.admin_communication_thread_since(p_contact uuid, p_after timestamptz)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_conversation uuid;
  v_contact_read timestamptz;
  v_messages jsonb;
BEGIN
  PERFORM public.admin_communication_require_contact(v_caller, p_contact);
  v_conversation := public.admin_communication_direct_conversation(v_caller, p_contact);
  SELECT p.last_read_at INTO v_contact_read FROM public.conversation_participants p
  WHERE p.conversation_id = v_conversation AND p.user_id = p_contact;
  SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.created_at, r.id), '[]'::jsonb) INTO v_messages
  FROM (
    SELECT m.id, m.sender_id, m.body, m.created_at, m.attachment_kind, m.attachment_path, m.forwarded,
           m.sender_id = v_caller AND coalesce(v_contact_read >= m.created_at, false) AS read,
           q.id AS reply_id, q.sender_id AS reply_sender_id, left(q.body, 200) AS reply_body, q.attachment_kind AS reply_kind
    FROM public.messages m
    LEFT JOIN public.messages q ON q.id = m.reply_to_id AND q.conversation_id = v_conversation
    WHERE m.conversation_id = v_conversation AND m.created_at > p_after - interval '30 seconds'
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT 200
  ) r;
  RETURN jsonb_build_object('contact_read_at', v_contact_read, 'messages', v_messages);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_thread_since(uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_communication_thread_since(uuid, timestamptz) TO authenticated;

-- One row of admin_communication_contacts; refused for a contact out of reach.
CREATE OR REPLACE FUNCTION public.admin_communication_contact(p_contact uuid)
RETURNS TABLE (
  id uuid, full_name text, username text, role text, last_message_body text, last_message_at timestamptz,
  last_message_mine boolean, last_message_kind text, unread_count integer
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_conversation uuid;
  v_read timestamptz;
BEGIN
  PERFORM public.admin_communication_require_contact(v_caller, p_contact);
  v_conversation := public.admin_communication_direct_conversation(v_caller, p_contact);
  SELECT p.last_read_at INTO v_read FROM public.conversation_participants p WHERE p.conversation_id = v_conversation AND p.user_id = v_caller;
  RETURN QUERY
  SELECT u.id, public.account_display_name(u.raw_app_meta_data, u.raw_user_meta_data), nullif(u.raw_app_meta_data ->> 'username', ''),
         u.raw_app_meta_data ->> 'role', left(m.body, 200), m.created_at, m.sender_id = v_caller, m.attachment_kind,
         (SELECT count(*)::integer FROM public.messages i
          WHERE i.conversation_id = v_conversation AND i.sender_id = p_contact AND (v_read IS NULL OR i.created_at > v_read))
  FROM auth.users u
  LEFT JOIN LATERAL (
    SELECT msg.body, msg.created_at, msg.sender_id, msg.attachment_kind FROM public.messages msg
    WHERE msg.conversation_id = v_conversation ORDER BY msg.created_at DESC, msg.id DESC LIMIT 1
  ) m ON true
  WHERE u.id = p_contact;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_contact(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_communication_contact(uuid) TO authenticated;

COMMIT;

-- Rollback (no data is lost): run 20261221200000_live_updates.sql again, then
--   BEGIN;
--   DROP FUNCTION public.admin_communication_contact(uuid);
--   DROP FUNCTION public.admin_communication_thread_since(uuid, timestamptz);
--   DROP FUNCTION public.live_missed(bigint);
--   DROP FUNCTION public.live_topics();
--   DROP FUNCTION public.live_send(text, text, text, jsonb);
--   COMMIT;
-- To switch live updates off entirely, use the rollback at the end of 20261221200000.
