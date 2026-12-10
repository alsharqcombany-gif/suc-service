-- Follow-up "Request update" on a maintenance card, and escalation to Admin
-- (user decision 2026-12-10).
--
-- The Maintenance Supervisor is late on an open card when it has had no
-- activity for 48 hours, or when its due date passed with no activity since.
-- Follow-up then has 24 hours to request an update; after a request the
-- supervisor has 24 hours to respond (any card activity). When either party
-- misses its deadline the card is escalated to the Admin dashboard. The
-- deadlines are evaluated in the application (src/features/monitor/escalation.ts);
-- this migration only records requests.
--
-- A request is an append-only card event (kind 'update_requested'), so it
-- appears in the card history, and it notifies the vehicle's supervisor.
--
-- Rollback (only if no request has been recorded, or after deleting them):
--   DELETE FROM public.maintenance_card_events WHERE kind = 'update_requested';
--   ALTER TABLE public.maintenance_card_events DROP CONSTRAINT maintenance_card_events_kind_check;
--   ALTER TABLE public.maintenance_card_events ADD CONSTRAINT maintenance_card_events_kind_check
--     CHECK (kind IN ('created', 'stage_changed', 'updated', 'inspection_saved', 'task_added', 'task_completed', 'trip_started'));
--   DROP FUNCTION public.maintenance_card_request_update(uuid, uuid, text);

ALTER TABLE public.maintenance_card_events DROP CONSTRAINT IF EXISTS maintenance_card_events_kind_check;
ALTER TABLE public.maintenance_card_events ADD CONSTRAINT maintenance_card_events_kind_check
  CHECK (kind IN ('created', 'stage_changed', 'updated', 'inspection_saved', 'task_added', 'task_completed', 'trip_started', 'update_requested'));

-- Records a request on an open card. Refuses a second request while the
-- previous one is still unanswered (no other card activity since), so
-- retries and double clicks do not create duplicates. The card row lock
-- serializes concurrent requests. Returns the event id.
CREATE OR REPLACE FUNCTION public.maintenance_card_request_update(p_card uuid, p_actor uuid, p_note text)
RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_card record;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_last_request timestamptz;
  v_last_activity timestamptz;
  v_event bigint;
BEGIN
  IF v_note IS NOT NULL AND char_length(v_note) > 500 THEN
    RAISE EXCEPTION 'suc:invalid' USING ERRCODE = 'P0001';
  END IF;

  SELECT c.id, c.status, c.card_number, c.updated_at, v.plate_number, v.supervisor_id, b.name AS branch_name
    INTO v_card
  FROM public.maintenance_cards c
  JOIN public.vehicles v ON v.id = c.vehicle_id
  JOIN public.branches b ON b.id = c.branch_id
  WHERE c.id = p_card
  FOR UPDATE OF c;
  IF NOT FOUND THEN RAISE EXCEPTION 'suc:not_found' USING ERRCODE = 'P0001'; END IF;
  IF v_card.status <> 'open' THEN RAISE EXCEPTION 'suc:closed' USING ERRCODE = 'P0001'; END IF;

  SELECT max(created_at) INTO v_last_request
  FROM public.maintenance_card_events WHERE card_id = p_card AND kind = 'update_requested';
  SELECT greatest(v_card.updated_at, max(created_at)) INTO v_last_activity
  FROM public.maintenance_card_events WHERE card_id = p_card AND kind <> 'update_requested';
  IF v_last_request IS NOT NULL AND v_last_request >= v_last_activity THEN
    RAISE EXCEPTION 'suc:already_requested' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.maintenance_card_events (card_id, actor_id, kind, note)
  VALUES (p_card, p_actor, 'update_requested', v_note)
  RETURNING id INTO v_event;

  IF v_card.supervisor_id IS NOT NULL AND v_card.supervisor_id IS DISTINCT FROM p_actor THEN
    INSERT INTO public.notifications (recipient_id, category, priority, title, body, entity_type, entity_id)
    VALUES (
      v_card.supervisor_id, 'maintenance', 'urgent',
      left('طلب تحديث من قسم المتابعة MC-' || v_card.card_number || ' · ' || v_card.plate_number, 200),
      left(coalesce(v_note, v_card.branch_name), 2000),
      'maintenance_card', p_card
    );
  END IF;
  RETURN v_event;
END;
$$;

REVOKE ALL ON FUNCTION public.maintenance_card_request_update(uuid, uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.maintenance_card_request_update(uuid, uuid, text) TO service_role;
