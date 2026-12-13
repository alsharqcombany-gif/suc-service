-- Delay monitoring: role-based maintenance delays, extension requests, and
-- the records road incidents will use (user decisions 2026-12-13).
--
-- User decisions:
--   * Delays are detected continuously by a database job (pg_cron, every
--     minute), not only while someone has the app open.
--   * Maintenance progress is measured ONLY by workflow status transitions:
--     a stage change (start, next stage, hold with a selected reason, resume),
--     a saved inspection, or a completed task. Edits, notes, comments,
--     "Request update", and photos alone never reset the stall clock.
--   * Thresholds escalate by level: L1 the vehicle's Maintenance Supervisor,
--     L2 Follow-up, L3 Admin. They come from Admin-configurable bands by plan
--     length (planned duration = expected completion − opening), each capped
--     at a share of the plan so the Admin hears before the deadline:
--       plan ≤ 24 h: 1 h / 2 h / 4 h;  plan > 24 h or no plan: 1 / 2 / 4 days;
--       caps: L1 ≤ ⅓, L2 ≤ ⅔, L3 ≤ 80 % of the plan.
--     (12 h → 1h/2h/4h; 3 days → 1d/2d/2.4d; 10 days → 1d/2d/4d.)
--   * A card is in one monitored state at a time: not started (stage
--     "detected"), stalled (no transition), on hold (own thresholds from the
--     hold's start), or overdue (past its expected completion: L2 at once, L3
--     after `overdueAdminHours`). A pending extension request pauses
--     escalation; Follow-up decides it (L3 Admin if undecided after
--     `extensionDecisionHours`), the Admin can decide or reverse a decision.
--     An approved extension moves the expected completion; the original date
--     and every request and decision are kept.
--   * Every delay records its type, level, responsible person, times, reason,
--     status (detected → acknowledged → resolved) and an append-only history.
--   * The expected completion date, once set, changes only through an
--     approved extension (it may be set once on a card that has none).
--
-- Contents:
--   1. delay_settings (single row, Admin-editable thresholds; validated by the app)
--   2. maintenance_cards.original_due_at and the due-date guard
--   3. card_extension_requests and card event kinds for them
--   4. delays and delay_events (append-only)
--   5. functions: extension request/decision, delay reason/ack/note, the monitor
--   6. pg_cron job "suc-delay-monitor" (every minute)
--
-- Access model unchanged: RLS forced, no policies, service_role only; the app
-- authorizes (`maintenance:manage`, `maintenance:extension-decide`,
-- `delays:settings`, …) before calling. No CHECK constraint calls a function.
--
-- Apply BEFORE deploying the app version that uses it. Safe to re-run.
-- Rollback: end of file.

BEGIN;

-- ── 1. Settings ─────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.delay_settings (
  id          smallint    PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  maintenance jsonb       NOT NULL,
  road        jsonb       NOT NULL,
  updated_by  uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT delay_settings_objects CHECK (jsonb_typeof(maintenance) = 'object' AND jsonb_typeof(road) = 'object')
);

INSERT INTO public.delay_settings (id, maintenance, road) VALUES (1,
  '{"bands":[{"maxPlanHours":24,"l1":1,"l2":2,"l3":4},{"maxPlanHours":null,"l1":24,"l2":48,"l3":96}],
    "capsPercent":{"l1":33.3333,"l2":66.6667,"l3":80},
    "hold":{"l1":24,"l2":48,"l3":96},
    "overdueAdminHours":24,
    "extensionDecisionHours":24}'::jsonb,
  '{"stopMinutes":10,"deviationMeters":1000,"deviationMinutes":2,"slowKmh":15,"slowMinutes":10,
    "speedToleranceKmh":10,"speedSeconds":60,"criticalOverKmh":30,"adminAfterMinutes":15}'::jsonb)
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.delay_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delay_settings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.delay_settings FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.delay_settings TO service_role;
REVOKE INSERT, DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.delay_settings FROM service_role;

-- ── 2. Original due date and the due-date guard ─────────────────────────────
ALTER TABLE public.maintenance_cards ADD COLUMN IF NOT EXISTS original_due_at timestamptz;
UPDATE public.maintenance_cards SET original_due_at = due_at WHERE original_due_at IS NULL AND due_at IS NOT NULL;

-- The expected completion may be set once; afterwards only an approved
-- extension (transaction flag set by card_extension_decide) moves it, and it
-- can never be removed. original_due_at is the first value and never changes.
CREATE OR REPLACE FUNCTION public.maintenance_cards_guard_due()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.original_due_at := NEW.due_at;
    RETURN NEW;
  END IF;
  IF NEW.due_at IS DISTINCT FROM OLD.due_at THEN
    IF OLD.due_at IS NULL THEN
      NEW.original_due_at := NEW.due_at;
    ELSIF NEW.due_at IS NULL OR coalesce(current_setting('suc.due_change', true), '') <> 'extension' THEN
      RAISE EXCEPTION 'suc:due_locked' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  IF OLD.original_due_at IS NOT NULL THEN
    NEW.original_due_at := OLD.original_due_at;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS maintenance_cards_guard_due ON public.maintenance_cards;
CREATE TRIGGER maintenance_cards_guard_due
  BEFORE INSERT OR UPDATE ON public.maintenance_cards
  FOR EACH ROW EXECUTE FUNCTION public.maintenance_cards_guard_due();
REVOKE ALL ON FUNCTION public.maintenance_cards_guard_due() FROM PUBLIC, anon, authenticated;

-- ── 3. Extension requests ───────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.card_extension_requests (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  card_id           uuid        NOT NULL REFERENCES public.maintenance_cards (id) ON DELETE RESTRICT,
  requested_by      uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  reason            text        NOT NULL CHECK (reason IN ('parts', 'financial_approval', 'admin_approval', 'resources', 'workshop', 'other')),
  note              text        CHECK (note IS NULL OR char_length(note) BETWEEN 2 AND 500),
  current_due_at    timestamptz NOT NULL,
  requested_due_at  timestamptz NOT NULL,
  status            text        NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by        uuid        REFERENCES auth.users (id) ON DELETE RESTRICT,
  decided_at        timestamptz,
  decision_note     text        CHECK (decision_note IS NULL OR char_length(decision_note) <= 500),
  /** The Admin reversed Follow-up's decision. */
  overridden        boolean     NOT NULL DEFAULT false,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT card_extension_later CHECK (requested_due_at > current_due_at),
  CONSTRAINT card_extension_other_note CHECK (reason <> 'other' OR note IS NOT NULL),
  CONSTRAINT card_extension_decided CHECK ((status = 'pending') = (decided_at IS NULL) AND (decided_at IS NULL) = (decided_by IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS card_extension_one_pending ON public.card_extension_requests (card_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS card_extension_card_idx ON public.card_extension_requests (card_id, created_at DESC);
CREATE INDEX IF NOT EXISTS card_extension_status_idx ON public.card_extension_requests (status, created_at DESC);
CREATE OR REPLACE TRIGGER card_extension_requests_set_updated_at
  BEFORE UPDATE ON public.card_extension_requests FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
ALTER TABLE public.card_extension_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.card_extension_requests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.card_extension_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.card_extension_requests TO service_role;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.card_extension_requests FROM service_role;

-- Card history shows requests and decisions (they never count as progress).
ALTER TABLE public.maintenance_card_events DROP CONSTRAINT IF EXISTS maintenance_card_events_kind_check;
ALTER TABLE public.maintenance_card_events ADD CONSTRAINT maintenance_card_events_kind_check
  CHECK (kind IN ('created', 'stage_changed', 'updated', 'inspection_saved', 'task_added', 'task_completed', 'trip_started',
                  'update_requested', 'extension_requested', 'extension_approved', 'extension_rejected'));

-- ── 4. Delays and their history ─────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.delays (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  kind             text        NOT NULL CHECK (kind IN ('maintenance', 'road')),
  type             text        NOT NULL,
  card_id          uuid        REFERENCES public.maintenance_cards (id) ON DELETE RESTRICT,
  trip_id          uuid        REFERENCES public.trips (id) ON DELETE RESTRICT,
  vehicle_id       uuid        REFERENCES public.vehicles (id) ON DELETE RESTRICT,
  branch_id        uuid        REFERENCES public.branches (id) ON DELETE RESTRICT,
  responsible_id   uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  status           text        NOT NULL DEFAULT 'detected' CHECK (status IN ('detected', 'acknowledged', 'resolved')),
  level            smallint    NOT NULL CHECK (level BETWEEN 1 AND 3),
  /** Start of the clock the thresholds run from (last transition, hold start, due date, or incident start). */
  clock_from       timestamptz NOT NULL,
  detected_at      timestamptz NOT NULL DEFAULT now(),
  level_at         timestamptz NOT NULL DEFAULT now(),
  /** Escalation paused while an extension request awaits a decision. */
  paused           boolean     NOT NULL DEFAULT false,
  reason           text        CHECK (reason IS NULL OR char_length(reason) BETWEEN 2 AND 500),
  reason_by        uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  reason_at        timestamptz,
  lat              double precision,
  lng              double precision,
  resolved_at      timestamptz,
  resolved_by      uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  resolution       text        CHECK (resolution IS NULL OR resolution IN ('progress', 'closed', 'extension', 'cleared', 'manual', 'superseded')),
  resolution_note  text        CHECK (resolution_note IS NULL OR char_length(resolution_note) <= 500),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT delays_type_check CHECK (
    (kind = 'maintenance' AND type IN ('not_started', 'stalled', 'on_hold', 'overdue') AND card_id IS NOT NULL)
    OR (kind = 'road' AND type IN ('unplanned_stop', 'route_deviation', 'slow_driving', 'overspeed') AND trip_id IS NOT NULL)
  ),
  CONSTRAINT delays_resolved_shape CHECK ((status = 'resolved') = (resolved_at IS NOT NULL AND resolution IS NOT NULL)),
  CONSTRAINT delays_reason_shape CHECK ((reason IS NULL) = (reason_at IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS delays_one_open_card ON public.delays (card_id) WHERE kind = 'maintenance' AND status <> 'resolved';
CREATE UNIQUE INDEX IF NOT EXISTS delays_one_open_trip_type ON public.delays (trip_id, type) WHERE kind = 'road' AND status <> 'resolved';
CREATE INDEX IF NOT EXISTS delays_open_idx ON public.delays (level, level_at DESC) WHERE status <> 'resolved';
CREATE INDEX IF NOT EXISTS delays_branch_idx ON public.delays (branch_id, status);
CREATE INDEX IF NOT EXISTS delays_vehicle_idx ON public.delays (vehicle_id, detected_at DESC);
CREATE INDEX IF NOT EXISTS delays_responsible_idx ON public.delays (responsible_id, status);
CREATE INDEX IF NOT EXISTS delays_card_idx ON public.delays (card_id, detected_at DESC) WHERE card_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS delays_trip_episode_idx ON public.delays (trip_id, type, clock_from) WHERE trip_id IS NOT NULL;
CREATE OR REPLACE TRIGGER delays_set_updated_at
  BEFORE UPDATE ON public.delays FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
ALTER TABLE public.delays ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delays FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.delays FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.delays TO service_role;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.delays FROM service_role;

CREATE TABLE IF NOT EXISTS public.delay_events (
  id          bigint      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  delay_id    uuid        NOT NULL REFERENCES public.delays (id) ON DELETE RESTRICT,
  kind        text        NOT NULL CHECK (kind IN ('detected', 'escalated', 'paused', 'resumed', 'reason', 'acknowledged', 'note', 'resolved')),
  level       smallint    CHECK (level IS NULL OR level BETWEEN 1 AND 3),
  actor_id    uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  note        text        CHECK (note IS NULL OR char_length(note) <= 500),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS delay_events_delay_idx ON public.delay_events (delay_id, created_at);
ALTER TABLE public.delay_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.delay_events FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.delay_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.delay_events TO service_role;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.delay_events FROM service_role;

-- ── 5. Functions ────────────────────────────────────────────────────────────

-- Thresholds in hours for a plan length (hours, or NULL without a plan):
-- the first band whose maxPlanHours covers it (the open band without a plan),
-- each value capped at its share of the plan. Strictly increasing, at least a minute.
CREATE OR REPLACE FUNCTION public.delay_thresholds(p_settings jsonb, p_plan_hours numeric)
RETURNS TABLE (l1 numeric, l2 numeric, l3 numeric)
LANGUAGE plpgsql IMMUTABLE SET search_path = '' AS $$
DECLARE
  v_band jsonb;
  v_caps jsonb := coalesce(p_settings -> 'capsPercent', '{}'::jsonb);
  v_minute numeric := 1.0 / 60;
BEGIN
  SELECT b INTO v_band
  FROM jsonb_array_elements(coalesce(p_settings -> 'bands', '[]'::jsonb)) AS b
  WHERE (b ->> 'maxPlanHours') IS NULL OR (p_plan_hours IS NOT NULL AND p_plan_hours <= (b ->> 'maxPlanHours')::numeric)
  ORDER BY ((b ->> 'maxPlanHours') IS NULL), (b ->> 'maxPlanHours')::numeric
  LIMIT 1;
  IF p_plan_hours IS NULL THEN
    SELECT b INTO v_band FROM jsonb_array_elements(coalesce(p_settings -> 'bands', '[]'::jsonb)) AS b
    ORDER BY ((b ->> 'maxPlanHours') IS NULL) DESC, (b ->> 'maxPlanHours')::numeric DESC LIMIT 1;
  END IF;
  l1 := coalesce((v_band ->> 'l1')::numeric, 24);
  l2 := coalesce((v_band ->> 'l2')::numeric, 48);
  l3 := coalesce((v_band ->> 'l3')::numeric, 96);
  IF p_plan_hours IS NOT NULL AND p_plan_hours > 0 THEN
    l1 := least(l1, round(p_plan_hours * coalesce((v_caps ->> 'l1')::numeric, 100) / 100 * 60) / 60);
    l2 := least(l2, round(p_plan_hours * coalesce((v_caps ->> 'l2')::numeric, 100) / 100 * 60) / 60);
    l3 := least(l3, round(p_plan_hours * coalesce((v_caps ->> 'l3')::numeric, 100) / 100 * 60) / 60);
  END IF;
  l1 := greatest(l1, v_minute);
  l2 := greatest(l2, l1 + v_minute);
  l3 := greatest(l3, l2 + v_minute);
  RETURN NEXT;
END;
$$;
REVOKE ALL ON FUNCTION public.delay_thresholds(jsonb, numeric) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delay_thresholds(jsonb, numeric) TO service_role;

-- The Supervisor asks to move an open card's expected completion. Pauses the
-- card's open delay (if any) until a decision. Returns the request id.
CREATE OR REPLACE FUNCTION public.card_extension_request(p_card uuid, p_actor uuid, p_reason text, p_note text, p_due timestamptz)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_card public.maintenance_cards%ROWTYPE;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_id uuid;
BEGIN
  SELECT * INTO v_card FROM public.maintenance_cards WHERE id = p_card FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'suc:not_found' USING ERRCODE = 'P0001'; END IF;
  IF v_card.status <> 'open' THEN RAISE EXCEPTION 'suc:closed' USING ERRCODE = 'P0001'; END IF;
  IF v_card.due_at IS NULL THEN RAISE EXCEPTION 'suc:no_due' USING ERRCODE = 'P0001'; END IF;
  IF p_due IS NULL OR p_due <= v_card.due_at OR p_due <= now() OR p_due > now() + interval '365 days' THEN
    RAISE EXCEPTION 'suc:invalid_due' USING ERRCODE = 'P0001';
  END IF;
  IF p_reason IS NULL OR p_reason NOT IN ('parts', 'financial_approval', 'admin_approval', 'resources', 'workshop', 'other')
     OR (v_note IS NOT NULL AND char_length(v_note) NOT BETWEEN 2 AND 500)
     OR (p_reason = 'other' AND v_note IS NULL) THEN
    RAISE EXCEPTION 'suc:invalid' USING ERRCODE = 'P0001';
  END IF;
  IF EXISTS (SELECT 1 FROM public.card_extension_requests WHERE card_id = p_card AND status = 'pending') THEN
    RAISE EXCEPTION 'suc:pending' USING ERRCODE = 'P0001';
  END IF;

  INSERT INTO public.card_extension_requests (card_id, requested_by, reason, note, current_due_at, requested_due_at)
  VALUES (p_card, p_actor, p_reason, v_note, v_card.due_at, p_due)
  RETURNING id INTO v_id;
  INSERT INTO public.maintenance_card_events (card_id, actor_id, kind, note)
  VALUES (p_card, p_actor, 'extension_requested', left(v_note, 1000));
  -- The open delay is documented and paused; the monitor keeps it paused while the request is pending.
  WITH d AS (
    UPDATE public.delays SET paused = true, status = 'acknowledged',
      reason = coalesce(reason, left(coalesce(v_note, p_reason), 500)), reason_by = coalesce(reason_by, p_actor), reason_at = coalesce(reason_at, now())
    WHERE card_id = p_card AND kind = 'maintenance' AND status <> 'resolved' AND NOT paused
    RETURNING id, level
  )
  INSERT INTO public.delay_events (delay_id, kind, level, actor_id, note)
  SELECT id, 'paused', level, p_actor, 'extension_requested' FROM d;
  RETURN v_id;
END;
$$;
REVOKE ALL ON FUNCTION public.card_extension_request(uuid, uuid, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.card_extension_request(uuid, uuid, text, text, timestamptz) TO service_role;

-- Decides a pending request (Follow-up or Admin), or reverses the latest
-- decision of an open card (`p_override`, Admin only, checked by the app).
-- Approval moves the expected completion to the requested date; reversing an
-- approval puts back the date it replaced (only while no later request exists).
CREATE OR REPLACE FUNCTION public.card_extension_decide(p_request uuid, p_actor uuid, p_approve boolean, p_note text, p_override boolean)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_req public.card_extension_requests%ROWTYPE;
  v_card public.maintenance_cards%ROWTYPE;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_status text := CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END;
BEGIN
  IF p_approve IS NULL OR (v_note IS NOT NULL AND char_length(v_note) > 500) THEN
    RAISE EXCEPTION 'suc:invalid' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_req FROM public.card_extension_requests WHERE id = p_request FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'suc:not_found' USING ERRCODE = 'P0001'; END IF;
  SELECT * INTO v_card FROM public.maintenance_cards WHERE id = v_req.card_id FOR UPDATE;
  IF v_card.status <> 'open' THEN RAISE EXCEPTION 'suc:closed' USING ERRCODE = 'P0001'; END IF;
  IF v_req.requested_by = p_actor THEN RAISE EXCEPTION 'suc:own_request' USING ERRCODE = 'P0001'; END IF;

  IF coalesce(p_override, false) THEN
    IF v_req.status = 'pending' OR v_req.status = v_status THEN RAISE EXCEPTION 'suc:invalid' USING ERRCODE = 'P0001'; END IF;
    IF EXISTS (SELECT 1 FROM public.card_extension_requests WHERE card_id = v_req.card_id AND created_at > v_req.created_at) THEN
      RAISE EXCEPTION 'suc:superseded' USING ERRCODE = 'P0001';
    END IF;
  ELSIF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'suc:decided' USING ERRCODE = 'P0001';
  END IF;

  UPDATE public.card_extension_requests
  SET status = v_status, decided_by = p_actor, decided_at = now(), decision_note = v_note, overridden = coalesce(p_override, false)
  WHERE id = p_request;

  PERFORM set_config('suc.due_change', 'extension', true);
  IF p_approve THEN
    UPDATE public.maintenance_cards SET due_at = v_req.requested_due_at WHERE id = v_card.id;
  ELSIF coalesce(p_override, false) AND v_card.due_at = v_req.requested_due_at THEN
    UPDATE public.maintenance_cards SET due_at = v_req.current_due_at WHERE id = v_card.id;
  END IF;
  PERFORM set_config('suc.due_change', '', true);

  INSERT INTO public.maintenance_card_events (card_id, actor_id, kind, note)
  VALUES (v_card.id, p_actor, CASE WHEN p_approve THEN 'extension_approved' ELSE 'extension_rejected' END, left(v_note, 1000));
  -- The monitor resumes (or resolves) the paused delay on its next run.
END;
$$;
REVOKE ALL ON FUNCTION public.card_extension_decide(uuid, uuid, boolean, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.card_extension_decide(uuid, uuid, boolean, text, boolean) TO service_role;

-- The responsible person records the reason (once; later reasons replace it
-- and stay in the history). Never resets a clock or stops escalation.
-- `p_action`: 'reason' (responsible only, checked by the app), 'acknowledge'
-- (Follow-up/Admin), 'note' (anyone allowed to see it), 'resolve' (Follow-up/
-- Admin, road incidents only: maintenance delays end with a status transition).
CREATE OR REPLACE FUNCTION public.delay_act(p_delay uuid, p_actor uuid, p_action text, p_note text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_delay public.delays%ROWTYPE;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
BEGIN
  IF p_action NOT IN ('reason', 'acknowledge', 'note', 'resolve')
     OR (v_note IS NOT NULL AND char_length(v_note) NOT BETWEEN 2 AND 500)
     OR (p_action IN ('reason', 'note') AND v_note IS NULL) THEN
    RAISE EXCEPTION 'suc:invalid' USING ERRCODE = 'P0001';
  END IF;
  SELECT * INTO v_delay FROM public.delays WHERE id = p_delay FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'suc:not_found' USING ERRCODE = 'P0001'; END IF;
  IF v_delay.status = 'resolved' THEN RAISE EXCEPTION 'suc:resolved' USING ERRCODE = 'P0001'; END IF;

  IF p_action = 'reason' THEN
    UPDATE public.delays SET reason = v_note, reason_by = p_actor, reason_at = now(), status = 'acknowledged' WHERE id = p_delay;
  ELSIF p_action = 'acknowledge' THEN
    UPDATE public.delays SET status = 'acknowledged' WHERE id = p_delay;
  ELSIF p_action = 'resolve' THEN
    IF v_delay.kind <> 'road' THEN RAISE EXCEPTION 'suc:invalid' USING ERRCODE = 'P0001'; END IF;
    UPDATE public.delays SET status = 'resolved', resolved_at = now(), resolved_by = p_actor, resolution = 'manual', resolution_note = v_note WHERE id = p_delay;
  END IF;
  INSERT INTO public.delay_events (delay_id, kind, level, actor_id, note)
  VALUES (p_delay, CASE p_action WHEN 'reason' THEN 'reason' WHEN 'acknowledge' THEN 'acknowledged' WHEN 'resolve' THEN 'resolved' ELSE 'note' END, v_delay.level, p_actor, v_note);
END;
$$;
REVOKE ALL ON FUNCTION public.delay_act(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delay_act(uuid, uuid, text, text) TO service_role;

-- ── Road incidents: helpers ─────────────────────────────────────────────────
-- Distance (m) from a point to the planned route line (origin → destination),
-- equirectangular projection: accurate to well under 1% at trip scales.
CREATE OR REPLACE FUNCTION public.delay_offroute_m(p_lat double precision, p_lng double precision, a_lat double precision, a_lng double precision, b_lat double precision, b_lng double precision)
RETURNS double precision
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  WITH k AS (SELECT 111320.0 * cos(radians((a_lat + b_lat) / 2)) AS kx, 110540.0 AS ky),
  v AS (
    SELECT (b_lng - a_lng) * kx AS dx, (b_lat - a_lat) * ky AS dy, (p_lng - a_lng) * kx AS px, (p_lat - a_lat) * ky AS py FROM k
  ),
  t AS (SELECT dx, dy, px, py, CASE WHEN dx * dx + dy * dy = 0 THEN 0 ELSE greatest(0, least(1, (px * dx + py * dy) / (dx * dx + dy * dy))) END AS u FROM v)
  SELECT sqrt((px - u * dx) ^ 2 + (py - u * dy) ^ 2) FROM t;
$$;
REVOKE ALL ON FUNCTION public.delay_offroute_m(double precision, double precision, double precision, double precision, double precision, double precision) FROM PUBLIC, anon, authenticated;

-- Straight-line distance (m) between two points (same projection).
CREATE OR REPLACE FUNCTION public.delay_distance_m(a_lat double precision, a_lng double precision, b_lat double precision, b_lng double precision)
RETURNS double precision
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT sqrt(((b_lng - a_lng) * 111320.0 * cos(radians((a_lat + b_lat) / 2))) ^ 2 + ((b_lat - a_lat) * 110540.0) ^ 2);
$$;
REVOKE ALL ON FUNCTION public.delay_distance_m(double precision, double precision, double precision, double precision) FROM PUBLIC, anon, authenticated;

-- One road condition on one trip. p_state: 'yes' (holds since p_clock), 'no'
-- (cleared), 'unknown' (no fresh data: leave as is). An episode is its
-- (trip, type, clock): it is raised once, so a resolved episode (by Follow-up,
-- for example an approved stop or route) is never raised again. Road incidents
-- start at level 2 (Follow-up). Returns the number of changes.
CREATE OR REPLACE FUNCTION public.delay_road_sync(
  p_trip record, p_type text, p_state text, p_clock timestamptz, p_lat double precision, p_lng double precision, p_now timestamptz
) RETURNS integer
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_open public.delays%ROWTYPE;
  v_id uuid;
  v_changes integer := 0;
BEGIN
  IF p_state = 'unknown' THEN RETURN 0; END IF;
  SELECT * INTO v_open FROM public.delays WHERE trip_id = p_trip.id AND type = p_type AND kind = 'road' AND status <> 'resolved' FOR UPDATE;
  IF FOUND AND (p_state = 'no' OR v_open.clock_from <> p_clock) THEN
    UPDATE public.delays SET status = 'resolved', resolved_at = p_now, resolution = 'cleared' WHERE id = v_open.id;
    INSERT INTO public.delay_events (delay_id, kind, level, note, created_at) VALUES (v_open.id, 'resolved', v_open.level, 'cleared', p_now);
    v_changes := v_changes + 1;
  ELSIF FOUND THEN
    IF v_open.responsible_id IS DISTINCT FROM p_trip.driver_id THEN UPDATE public.delays SET responsible_id = p_trip.driver_id WHERE id = v_open.id; END IF;
    RETURN 0;
  END IF;
  IF p_state = 'yes' AND NOT EXISTS (
    SELECT 1 FROM public.delays WHERE trip_id = p_trip.id AND type = p_type AND kind = 'road' AND clock_from = p_clock
  ) THEN
    INSERT INTO public.delays (kind, type, trip_id, vehicle_id, branch_id, responsible_id, level, clock_from, detected_at, level_at, lat, lng)
    VALUES ('road', p_type, p_trip.id, p_trip.vehicle_id, p_trip.branch_id, p_trip.driver_id, 2, p_clock, p_now, p_now, p_lat, p_lng)
    RETURNING id INTO v_id;
    INSERT INTO public.delay_events (delay_id, kind, level, created_at) VALUES (v_id, 'detected', 2, p_now);
    v_changes := v_changes + 1;
  END IF;
  RETURN v_changes;
END;
$$;
REVOKE ALL ON FUNCTION public.delay_road_sync(record, text, text, timestamptz, double precision, double precision, timestamptz) FROM PUBLIC, anon, authenticated;

-- The monitor: evaluates every open card (and escalates open road incidents)
-- at `p_now`. Idempotent; one run at a time. Returns the number of changes.
CREATE OR REPLACE FUNCTION public.delay_monitor_run(p_now timestamptz DEFAULT now())
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_settings public.delay_settings%ROWTYPE;
  v_m jsonb;
  v_card record;
  v_open public.delays%ROWTYPE;
  v_has_open boolean;
  v_pending boolean;
  v_progress timestamptz;
  v_plan numeric;
  v_type text;
  v_clock timestamptz;
  v_t record;
  v_l1 numeric; v_l2 numeric; v_l3 numeric;
  v_level smallint;
  v_id uuid;
  v_changes integer := 0;
  v_hour interval := interval '1 hour';
  v_r jsonb;
  v_trip record;
  v_state text;
  v_clock2 timestamptz;
  v_lat double precision; v_lng double precision;
  v_last_on timestamptz; v_last_at timestamptz; v_run_start timestamptz; v_run_n integer;
  v_first_lat double precision; v_first_lng double precision; v_progress_kmh double precision;
  v_fresh interval := interval '5 minutes';
BEGIN
  IF NOT pg_try_advisory_xact_lock(hashtext('suc-delay-monitor')) THEN RETURN 0; END IF;
  SELECT * INTO v_settings FROM public.delay_settings WHERE id = 1;
  v_m := coalesce(v_settings.maintenance, '{}'::jsonb);

  -- Cards that are no longer open end their delay.
  WITH d AS (
    UPDATE public.delays d SET status = 'resolved', resolved_at = p_now, resolution = 'closed'
    FROM public.maintenance_cards c
    WHERE d.card_id = c.id AND d.kind = 'maintenance' AND d.status <> 'resolved' AND c.status <> 'open'
    RETURNING d.id, d.level
  )
  INSERT INTO public.delay_events (delay_id, kind, level, note, created_at) SELECT id, 'resolved', level, 'closed', p_now FROM d;

  FOR v_card IN
    SELECT c.id, c.stage, c.due_at, c.opened_at, c.expected_duration_hours, c.vehicle_id, c.branch_id, v.supervisor_id
    FROM public.maintenance_cards c JOIN public.vehicles v ON v.id = c.vehicle_id
    WHERE c.status = 'open'
  LOOP
    SELECT * INTO v_open FROM public.delays WHERE card_id = v_card.id AND kind = 'maintenance' AND status <> 'resolved' FOR UPDATE;
    v_has_open := FOUND;
    v_pending := EXISTS (SELECT 1 FROM public.card_extension_requests WHERE card_id = v_card.id AND status = 'pending');
    IF v_pending THEN
      IF v_has_open AND NOT v_open.paused THEN
        UPDATE public.delays SET paused = true WHERE id = v_open.id;
        INSERT INTO public.delay_events (delay_id, kind, level, note, created_at) VALUES (v_open.id, 'paused', v_open.level, 'extension_requested', p_now);
        v_changes := v_changes + 1;
      END IF;
      CONTINUE;
    END IF;

    -- Last meaningful transition (status changes, saved inspection, completed task).
    SELECT max(e.created_at) INTO v_progress FROM public.maintenance_card_events e
    WHERE e.card_id = v_card.id AND e.created_at <= p_now
      AND (e.kind IN ('inspection_saved', 'task_completed') OR (e.kind = 'stage_changed' AND e.from_stage IS DISTINCT FROM e.to_stage));
    v_progress := greatest(v_card.opened_at, coalesce(v_progress, v_card.opened_at));
    v_plan := CASE
      WHEN v_card.due_at IS NOT NULL AND v_card.due_at > v_card.opened_at THEN extract(epoch FROM v_card.due_at - v_card.opened_at) / 3600
      WHEN v_card.expected_duration_hours IS NOT NULL THEN v_card.expected_duration_hours
    END;

    IF v_card.due_at IS NOT NULL AND p_now >= v_card.due_at THEN
      v_type := 'overdue'; v_clock := v_card.due_at;
      v_l1 := 0; v_l2 := 0; v_l3 := greatest(coalesce((v_m ->> 'overdueAdminHours')::numeric, 24), 1.0 / 60);
    ELSIF v_card.stage = 'on_hold' THEN
      v_type := 'on_hold'; v_clock := v_progress;
      v_l1 := greatest(coalesce((v_m #>> '{hold,l1}')::numeric, 24), 1.0 / 60);
      v_l2 := greatest(coalesce((v_m #>> '{hold,l2}')::numeric, 48), v_l1);
      v_l3 := greatest(coalesce((v_m #>> '{hold,l3}')::numeric, 96), v_l2);
    ELSE
      v_type := CASE WHEN v_card.stage = 'detected' THEN 'not_started' ELSE 'stalled' END; v_clock := v_progress;
      SELECT * INTO v_t FROM public.delay_thresholds(v_m, v_plan);
      v_l1 := v_t.l1; v_l2 := v_t.l2; v_l3 := v_t.l3;
    END IF;
    v_level := CASE
      WHEN p_now >= v_clock + v_l3 * v_hour THEN 3
      WHEN p_now >= v_clock + v_l2 * v_hour THEN 2
      WHEN p_now >= v_clock + v_l1 * v_hour THEN 1
      ELSE 0 END;

    IF v_has_open AND (v_level = 0 OR v_open.type <> v_type) THEN
      UPDATE public.delays SET status = 'resolved', resolved_at = p_now,
        resolution = CASE WHEN v_level = 0 AND v_open.type = 'overdue' THEN 'extension' WHEN v_level = 0 THEN 'progress' ELSE 'superseded' END
      WHERE id = v_open.id;
      INSERT INTO public.delay_events (delay_id, kind, level, note, created_at)
      VALUES (v_open.id, 'resolved', v_open.level, CASE WHEN v_level = 0 THEN 'progress' ELSE 'superseded' END, p_now);
      v_has_open := false;
      v_changes := v_changes + 1;
    END IF;
    IF v_level = 0 THEN CONTINUE; END IF;

    IF NOT v_has_open THEN
      INSERT INTO public.delays (kind, type, card_id, vehicle_id, branch_id, responsible_id, level, clock_from, detected_at, level_at)
      VALUES ('maintenance', v_type, v_card.id, v_card.vehicle_id, v_card.branch_id, v_card.supervisor_id, v_level, v_clock, p_now, p_now)
      RETURNING id INTO v_id;
      INSERT INTO public.delay_events (delay_id, kind, level, created_at) VALUES (v_id, 'detected', v_level, p_now);
      v_changes := v_changes + 1;
    ELSE
      IF v_open.paused THEN
        UPDATE public.delays SET paused = false WHERE id = v_open.id;
        INSERT INTO public.delay_events (delay_id, kind, level, created_at) VALUES (v_open.id, 'resumed', v_open.level, p_now);
        v_changes := v_changes + 1;
      END IF;
      IF v_level > v_open.level THEN
        UPDATE public.delays SET level = v_level, level_at = p_now WHERE id = v_open.id;
        INSERT INTO public.delay_events (delay_id, kind, level, created_at) VALUES (v_open.id, 'escalated', v_level, p_now);
        v_changes := v_changes + 1;
      END IF;
      IF v_open.responsible_id IS DISTINCT FROM v_card.supervisor_id THEN
        UPDATE public.delays SET responsible_id = v_card.supervisor_id WHERE id = v_open.id;
      END IF;
    END IF;
  END LOOP;

  -- Road incidents (2026-12-13) on started, open trips, from the traveler's
  -- tracking state and GPS points (accuracy ≤ 100 m; a fix's accuracy is
  -- allowed for before calling it off route). Overspeed needs road speed
  -- limits from a map provider and is not detected yet.
  v_r := coalesce(v_settings.road, '{}'::jsonb);
  WITH d AS (
    UPDATE public.delays d SET status = 'resolved', resolved_at = p_now, resolution = 'cleared'
    FROM public.trips t
    WHERE d.trip_id = t.id AND d.kind = 'road' AND d.status <> 'resolved' AND t.ended_at IS NOT NULL
    RETURNING d.id, d.level
  )
  INSERT INTO public.delay_events (delay_id, kind, level, note, created_at) SELECT id, 'resolved', level, 'cleared', p_now FROM d;

  FOR v_trip IN
    SELECT t.id, t.driver_id, t.vehicle_id, t.branch_id, t.started_at, t.expected_arrival_at,
           t.origin_latitude::double precision AS o_lat, t.origin_longitude::double precision AS o_lng,
           t.destination_latitude::double precision AS d_lat, t.destination_longitude::double precision AS d_lng,
           s.status AS tracking, s.stop_started_at, s.anchor_latitude::double precision AS a_lat, s.anchor_longitude::double precision AS a_lng,
           coalesce(cardinality(s.inside_zones), 0) AS zones
    FROM public.trips t LEFT JOIN public.tracking_state s ON s.user_id = t.driver_id
    WHERE t.ended_at IS NULL AND t.started_at IS NOT NULL AND t.started_at <= p_now
  LOOP
    -- 1. Unplanned stop: continuous stop of stopMinutes, outside a branch or
    --    workshop geofence and away (300 m) from the trip's origin and destination.
    v_clock2 := greatest(v_trip.stop_started_at, v_trip.started_at);
    v_state := CASE
      WHEN v_trip.tracking IS DISTINCT FROM 'active' THEN 'unknown'
      WHEN v_trip.stop_started_at IS NULL THEN 'no'
      WHEN v_trip.zones > 0 THEN 'no'
      WHEN v_trip.d_lat IS NOT NULL AND public.delay_distance_m(v_trip.a_lat, v_trip.a_lng, v_trip.d_lat, v_trip.d_lng) <= 300 THEN 'no'
      WHEN v_trip.o_lat IS NOT NULL AND public.delay_distance_m(v_trip.a_lat, v_trip.a_lng, v_trip.o_lat, v_trip.o_lng) <= 300 THEN 'no'
      WHEN v_clock2 <= p_now - make_interval(mins => greatest(coalesce((v_r ->> 'stopMinutes')::integer, 10), 1)) THEN 'yes'
      ELSE 'no' END;
    v_changes := v_changes + public.delay_road_sync(v_trip, 'unplanned_stop', v_state, v_clock2, v_trip.a_lat, v_trip.a_lng, p_now);

    -- 2. Route deviation: every fix since the last on-route one is farther than
    --    deviationMeters (beyond its accuracy) from the planned line, for deviationMinutes.
    IF v_trip.o_lat IS NOT NULL AND v_trip.d_lat IS NOT NULL THEN
      WITH pts AS (
        SELECT recorded_at, latitude::double precision AS lat, longitude::double precision AS lng,
               public.delay_offroute_m(latitude::double precision, longitude::double precision, v_trip.o_lat, v_trip.o_lng, v_trip.d_lat, v_trip.d_lng) - coalesce(accuracy_m, 0)::double precision AS off
        FROM public.location_reports
        WHERE user_id = v_trip.driver_id AND recorded_at >= greatest(v_trip.started_at, p_now - interval '6 hours') AND recorded_at <= p_now
          AND coalesce(accuracy_m, 0) <= 100
      )
      SELECT max(recorded_at) FILTER (WHERE off <= coalesce((v_r ->> 'deviationMeters')::double precision, 1000)), max(recorded_at)
      INTO v_last_on, v_last_at FROM pts;
      SELECT min(recorded_at), count(*) INTO v_run_start, v_run_n FROM public.location_reports
      WHERE user_id = v_trip.driver_id AND recorded_at > coalesce(v_last_on, '-infinity'::timestamptz)
        AND recorded_at >= greatest(v_trip.started_at, p_now - interval '6 hours')
        AND recorded_at <= p_now AND coalesce(accuracy_m, 0) <= 100;
      SELECT latitude::double precision, longitude::double precision INTO v_lat, v_lng FROM public.location_reports
      WHERE user_id = v_trip.driver_id AND recorded_at <= p_now ORDER BY recorded_at DESC LIMIT 1;
      v_state := CASE
        WHEN v_last_at IS NULL THEN 'unknown'
        WHEN v_last_on IS NOT NULL AND v_last_on = v_last_at THEN 'no'
        WHEN v_last_at < p_now - v_fresh THEN 'unknown'
        WHEN v_run_n >= 2 AND v_run_start <= p_now - make_interval(mins => greatest(coalesce((v_r ->> 'deviationMinutes')::integer, 2), 1)) THEN 'yes'
        WHEN v_run_n >= 1 THEN 'unknown'
        ELSE 'no' END;
      v_changes := v_changes + public.delay_road_sync(v_trip, 'route_deviation', v_state, v_run_start, v_lat, v_lng, p_now);
    END IF;

    -- 3. Slow driving: every fix since the last one at or above slowKmh is
    --    slower, for slowMinutes, while moving (not a stop) and with too little
    --    progress (toward the destination, or overall) or past the expected arrival.
    SELECT max(recorded_at) FILTER (WHERE speed_mps IS NULL OR speed_mps * 3.6 >= coalesce((v_r ->> 'slowKmh')::double precision, 15)), max(recorded_at)
    INTO v_last_on, v_last_at FROM public.location_reports
    WHERE user_id = v_trip.driver_id AND recorded_at >= greatest(v_trip.started_at, p_now - interval '6 hours') AND recorded_at <= p_now
      AND coalesce(accuracy_m, 0) <= 100;
    SELECT min(recorded_at), count(*) INTO v_run_start, v_run_n FROM public.location_reports
    WHERE user_id = v_trip.driver_id AND recorded_at > coalesce(v_last_on, '-infinity'::timestamptz)
      AND recorded_at >= greatest(v_trip.started_at, p_now - interval '6 hours') AND recorded_at <= p_now AND coalesce(accuracy_m, 0) <= 100;
    SELECT latitude::double precision, longitude::double precision INTO v_first_lat, v_first_lng FROM public.location_reports
    WHERE user_id = v_trip.driver_id AND recorded_at = v_run_start LIMIT 1;
    SELECT latitude::double precision, longitude::double precision INTO v_lat, v_lng FROM public.location_reports
    WHERE user_id = v_trip.driver_id AND recorded_at <= p_now ORDER BY recorded_at DESC LIMIT 1;
    v_progress_kmh := CASE
      WHEN v_run_start IS NULL OR v_last_at IS NULL OR v_last_at <= v_run_start THEN NULL
      WHEN v_trip.d_lat IS NOT NULL THEN
        (public.delay_distance_m(v_first_lat, v_first_lng, v_trip.d_lat, v_trip.d_lng) - public.delay_distance_m(v_lat, v_lng, v_trip.d_lat, v_trip.d_lng))
        / 1000.0 / (extract(epoch FROM v_last_at - v_run_start) / 3600.0)
      ELSE public.delay_distance_m(v_first_lat, v_first_lng, v_lat, v_lng) / 1000.0 / (extract(epoch FROM v_last_at - v_run_start) / 3600.0)
    END;
    v_state := CASE
      WHEN v_last_at IS NULL THEN 'unknown'
      WHEN v_last_on IS NOT NULL AND v_last_on = v_last_at THEN 'no'
      WHEN v_last_at < p_now - v_fresh THEN 'unknown'
      WHEN v_trip.stop_started_at IS NOT NULL THEN 'no'
      WHEN v_run_n >= 2 AND v_run_start <= p_now - make_interval(mins => greatest(coalesce((v_r ->> 'slowMinutes')::integer, 10), 1))
        AND (coalesce(v_progress_kmh, 0) < coalesce((v_r ->> 'slowKmh')::double precision, 15) OR (v_trip.expected_arrival_at IS NOT NULL AND p_now > v_trip.expected_arrival_at)) THEN 'yes'
      WHEN v_run_n >= 1 THEN 'unknown'
      ELSE 'no' END;
    v_changes := v_changes + public.delay_road_sync(v_trip, 'slow_driving', v_state, v_run_start, v_lat, v_lng, p_now);
  END LOOP;

  -- Road incidents: Follow-up hears at detection (level 2); the Admin when still unresolved after adminAfterMinutes.
  WITH d AS (
    UPDATE public.delays SET level = 3, level_at = p_now
    WHERE kind = 'road' AND status <> 'resolved' AND level < 3
      AND detected_at <= p_now - make_interval(mins => greatest(coalesce((v_settings.road ->> 'adminAfterMinutes')::integer, 15), 1))
    RETURNING id
  )
  INSERT INTO public.delay_events (delay_id, kind, level, created_at) SELECT id, 'escalated', 3, p_now FROM d;

  RETURN v_changes;
END;
$$;
REVOKE ALL ON FUNCTION public.delay_monitor_run(timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delay_monitor_run(timestamptz) TO service_role;

-- ── 6. Schedule ─────────────────────────────────────────────────────────────
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'suc-delay-monitor';
SELECT cron.schedule('suc-delay-monitor', '* * * * *', 'SELECT public.delay_monitor_run();');

COMMIT;

-- Rollback (delay records, extension requests and settings are lost; approved
-- extensions keep the due dates they set):
--   BEGIN;
--   SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'suc-delay-monitor';
--   DROP FUNCTION public.delay_monitor_run(timestamptz);
--   DROP FUNCTION public.delay_road_sync(record, text, text, timestamptz, double precision, double precision, timestamptz);
--   DROP FUNCTION public.delay_distance_m(double precision, double precision, double precision, double precision);
--   DROP FUNCTION public.delay_offroute_m(double precision, double precision, double precision, double precision, double precision, double precision);
--   DROP FUNCTION public.delay_act(uuid, uuid, text, text);
--   DROP FUNCTION public.card_extension_decide(uuid, uuid, boolean, text, boolean);
--   DROP FUNCTION public.card_extension_request(uuid, uuid, text, text, timestamptz);
--   DROP FUNCTION public.delay_thresholds(jsonb, numeric);
--   DROP TABLE public.delay_events; DROP TABLE public.delays;
--   DELETE FROM public.maintenance_card_events WHERE kind IN ('extension_requested', 'extension_approved', 'extension_rejected');
--   ALTER TABLE public.maintenance_card_events DROP CONSTRAINT maintenance_card_events_kind_check;
--   ALTER TABLE public.maintenance_card_events ADD CONSTRAINT maintenance_card_events_kind_check
--     CHECK (kind IN ('created', 'stage_changed', 'updated', 'inspection_saved', 'task_added', 'task_completed', 'trip_started', 'update_requested'));
--   DROP TABLE public.card_extension_requests;
--   DROP TRIGGER maintenance_cards_guard_due ON public.maintenance_cards;
--   DROP FUNCTION public.maintenance_cards_guard_due();
--   ALTER TABLE public.maintenance_cards DROP COLUMN original_due_at;
--   DROP TABLE public.delay_settings;
--   COMMIT;
