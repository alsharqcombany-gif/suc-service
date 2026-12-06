-- First data tables behind the Admin pages (Dashboard, Branches, Notifications,
-- Reports, Trips, Saved, Communication, Technical Support).
--
-- Scope: only what the pages already display, plus the confirmed business
-- rules in docs/BUSINESS_RULES.md. Rules that are still open in
-- docs/OPEN_QUESTIONS.md (card/task status workflows, delay definition, cost
-- approvals, trip workflow, message retention, location retention) are NOT
-- encoded; those columns are nullable or minimal so they can be extended.
--
--   Page              Tables
--   Branches          branches (+ supervisor_id, maintenance_center_id), maintenance_centers
--   Dashboard/Reports vehicles, vehicle_supervisor_assignments, maintenance_cards,
--                     maintenance_tasks, view branch_operational_summary
--   Notifications     notifications
--   Trips             trips, location_reports (Saudi bounding box enforced)
--   Saved             saved_items
--   Communication     conversations, conversation_participants, messages
--   Technical Support support_tickets
--
-- Access model (same as the existing tables): RLS on with no policies, no
-- privileges for anon/authenticated; only the server (service role, after a
-- permission check in the app) reads or writes. Role-based RLS policies are an
-- open decision.
--
-- Safe to re-run (IF NOT EXISTS / OR REPLACE throughout). Requires
-- 20261205210000_branches.sql. Applied to suc-services on 2026-12-05 through
-- the SQL editor. Rollback: see the end of this file.

BEGIN;

-- ── Maintenance centers (workshops) ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.maintenance_centers (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name        text        NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 2 AND 150),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS maintenance_centers_name_key ON public.maintenance_centers (lower(name));
CREATE OR REPLACE TRIGGER maintenance_centers_set_updated_at
  BEFORE UPDATE ON public.maintenance_centers FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ── Branch: supervisor and maintenance center shown on the Branches page ────
ALTER TABLE public.branches
  ADD COLUMN IF NOT EXISTS supervisor_id         uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS maintenance_center_id uuid REFERENCES public.maintenance_centers (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS branches_supervisor_idx ON public.branches (supervisor_id) WHERE supervisor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS branches_maintenance_center_idx ON public.branches (maintenance_center_id) WHERE maintenance_center_id IS NOT NULL;

-- ── Vehicles ────────────────────────────────────────────────────────────────
-- Status values are the fleet statuses on the Dashboard/Reports chart.
-- Business rule: one assigned maintenance supervisor per vehicle (single
-- column). Whether a vehicle may exist before assignment is open, so nullable.
CREATE TABLE IF NOT EXISTS public.vehicles (
  id             uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id      uuid        NOT NULL REFERENCES public.branches (id) ON DELETE RESTRICT,
  plate_number   text        NOT NULL CHECK (plate_number = btrim(plate_number) AND char_length(plate_number) BETWEEN 2 AND 20),
  description    text        CHECK (description IS NULL OR char_length(description) <= 200),
  status         text        NOT NULL DEFAULT 'operational' CHECK (status IN ('operational', 'in_maintenance', 'needs_follow_up')),
  supervisor_id  uuid        REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS vehicles_plate_number_key ON public.vehicles (upper(plate_number));
CREATE INDEX IF NOT EXISTS vehicles_branch_status_idx ON public.vehicles (branch_id, status);
CREATE INDEX IF NOT EXISTS vehicles_supervisor_idx ON public.vehicles (supervisor_id) WHERE supervisor_id IS NOT NULL;
CREATE OR REPLACE TRIGGER vehicles_set_updated_at
  BEFORE UPDATE ON public.vehicles FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Business rule: a reassignment records previous and new supervisor, date,
-- reason, and who made the change. Append-only (no UPDATE/DELETE grants).
CREATE TABLE IF NOT EXISTS public.vehicle_supervisor_assignments (
  id                      uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id              uuid        NOT NULL REFERENCES public.vehicles (id) ON DELETE RESTRICT,
  previous_supervisor_id  uuid        REFERENCES auth.users (id) ON DELETE RESTRICT,
  new_supervisor_id       uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  reason                  text        NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 2 AND 500),
  changed_by              uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  changed_at              timestamptz NOT NULL DEFAULT now(),
  CHECK (previous_supervisor_id IS DISTINCT FROM new_supervisor_id)
);
CREATE INDEX IF NOT EXISTS vehicle_supervisor_assignments_vehicle_idx
  ON public.vehicle_supervisor_assignments (vehicle_id, changed_at DESC);

-- ── Maintenance cards and tasks ─────────────────────────────────────────────
-- Only 'open'/'closed' are stored: the detailed card workflow is undecided.
-- Amounts are SAR estimates as shown on the dashboard (cost rules are open).
CREATE TABLE IF NOT EXISTS public.maintenance_cards (
  id                            uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id                    uuid          NOT NULL REFERENCES public.vehicles (id) ON DELETE RESTRICT,
  branch_id                     uuid          NOT NULL REFERENCES public.branches (id) ON DELETE RESTRICT,
  maintenance_center_id         uuid          REFERENCES public.maintenance_centers (id) ON DELETE RESTRICT,
  title                         text          NOT NULL CHECK (char_length(btrim(title)) BETWEEN 2 AND 200),
  description                   text          CHECK (description IS NULL OR char_length(description) <= 4000),
  status                        text          NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  due_at                        timestamptz,
  estimated_cost_sar            numeric(12,2) CHECK (estimated_cost_sar IS NULL OR estimated_cost_sar >= 0),
  paid_sar                      numeric(12,2) NOT NULL DEFAULT 0 CHECK (paid_sar >= 0),
  opened_by                     uuid          REFERENCES auth.users (id) ON DELETE RESTRICT,
  opened_at                     timestamptz   NOT NULL DEFAULT now(),
  final_inspection_approved_by  uuid          REFERENCES auth.users (id) ON DELETE RESTRICT,
  final_inspection_approved_at  timestamptz,
  closed_by                     uuid          REFERENCES auth.users (id) ON DELETE RESTRICT,
  closed_at                     timestamptz,
  updated_at                    timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT maintenance_cards_inspection_pair CHECK ((final_inspection_approved_by IS NULL) = (final_inspection_approved_at IS NULL)),
  CONSTRAINT maintenance_cards_closed_pair CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
  -- Business rule: no closing without an approved final inspection.
  CONSTRAINT maintenance_cards_closed_after_inspection CHECK (status = 'open' OR final_inspection_approved_at IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS maintenance_cards_open_branch_idx ON public.maintenance_cards (branch_id, due_at) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS maintenance_cards_vehicle_idx ON public.maintenance_cards (vehicle_id, opened_at DESC);
CREATE INDEX IF NOT EXISTS maintenance_cards_center_idx ON public.maintenance_cards (maintenance_center_id) WHERE maintenance_center_id IS NOT NULL;
CREATE OR REPLACE TRIGGER maintenance_cards_set_updated_at
  BEFORE UPDATE ON public.maintenance_cards FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.maintenance_tasks (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  card_id       uuid        NOT NULL REFERENCES public.maintenance_cards (id) ON DELETE RESTRICT,
  title         text        NOT NULL CHECK (char_length(btrim(title)) BETWEEN 2 AND 200),
  completed_by  uuid        REFERENCES auth.users (id) ON DELETE RESTRICT,
  completed_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT maintenance_tasks_completed_pair CHECK ((completed_by IS NULL) = (completed_at IS NULL))
);
CREATE INDEX IF NOT EXISTS maintenance_tasks_card_idx ON public.maintenance_tasks (card_id);
CREATE OR REPLACE TRIGGER maintenance_tasks_set_updated_at
  BEFORE UPDATE ON public.maintenance_tasks FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Business rule: a card closes only when all its tasks are complete. Tasks of
-- a closed card cannot be added, changed, or removed (reopening is undecided).
-- The task trigger locks the card row FOR SHARE, so it serializes with a
-- concurrent close (UPDATE takes a conflicting row lock).
CREATE OR REPLACE FUNCTION public.maintenance_cards_guard_close()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.status = 'closed' AND (TG_OP = 'INSERT' OR OLD.status <> 'closed') THEN
    IF EXISTS (SELECT 1 FROM public.maintenance_tasks t WHERE t.card_id = NEW.id AND t.completed_at IS NULL) THEN
      RAISE EXCEPTION 'maintenance card % has incomplete tasks', NEW.id USING ERRCODE = '23514';
    END IF;
  ELSIF TG_OP = 'UPDATE' AND OLD.status = 'closed' AND NEW.status <> 'closed' THEN
    RAISE EXCEPTION 'reopening a closed maintenance card is not allowed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER maintenance_cards_guard_close
  BEFORE INSERT OR UPDATE OF status ON public.maintenance_cards
  FOR EACH ROW EXECUTE FUNCTION public.maintenance_cards_guard_close();

CREATE OR REPLACE FUNCTION public.maintenance_tasks_guard_closed_card()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_status text;
BEGIN
  SELECT c.status INTO v_status FROM public.maintenance_cards c
  WHERE c.id = CASE WHEN TG_OP = 'DELETE' THEN OLD.card_id ELSE NEW.card_id END
  FOR SHARE;
  IF v_status = 'closed' THEN
    RAISE EXCEPTION 'tasks of a closed maintenance card cannot change' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.card_id <> OLD.card_id THEN
    RAISE EXCEPTION 'a task cannot move to another card' USING ERRCODE = '23514';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$$;
CREATE OR REPLACE TRIGGER maintenance_tasks_guard_closed_card
  BEFORE INSERT OR UPDATE OR DELETE ON public.maintenance_tasks
  FOR EACH ROW EXECUTE FUNCTION public.maintenance_tasks_guard_closed_card();

-- ── Notifications ───────────────────────────────────────────────────────────
-- Categories and priorities are the ones the notifications center shows.
CREATE TABLE IF NOT EXISTS public.notifications (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id  uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  category      text        NOT NULL CHECK (category IN ('maintenance', 'workshop', 'parts', 'trips', 'approvals')),
  priority      text        NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'urgent')),
  title         text        NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 200),
  body          text        CHECK (body IS NULL OR char_length(body) <= 2000),
  -- Optional link to the record the notification is about.
  entity_type   text        CHECK (entity_type IN ('branch', 'vehicle', 'maintenance_card', 'trip', 'support_ticket')),
  entity_id     uuid,
  read_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notifications_entity_pair CHECK ((entity_type IS NULL) = (entity_id IS NULL))
);
CREATE INDEX IF NOT EXISTS notifications_recipient_idx ON public.notifications (recipient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS notifications_unread_idx ON public.notifications (recipient_id) WHERE read_at IS NULL;

-- ── Trips and locations ─────────────────────────────────────────────────────
-- Trip status is derived from started_at/ended_at; the trip workflow is open.
CREATE TABLE IF NOT EXISTS public.trips (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  driver_id    uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  vehicle_id   uuid        REFERENCES public.vehicles (id) ON DELETE RESTRICT,
  branch_id    uuid        REFERENCES public.branches (id) ON DELETE RESTRICT,
  origin       text        CHECK (origin IS NULL OR char_length(origin) <= 200),
  destination  text        CHECK (destination IS NULL OR char_length(destination) <= 200),
  started_at   timestamptz,
  ended_at     timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT trips_end_after_start CHECK (ended_at IS NULL OR (started_at IS NOT NULL AND ended_at >= started_at))
);
CREATE INDEX IF NOT EXISTS trips_driver_idx ON public.trips (driver_id, created_at DESC);
CREATE INDEX IF NOT EXISTS trips_active_idx ON public.trips (started_at) WHERE ended_at IS NULL;
CREATE OR REPLACE TRIGGER trips_set_updated_at
  BEFORE UPDATE ON public.trips FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Location points for the Trips map. Saudi-only scope is enforced here with a
-- bounding box around the Kingdom (lat 16–32.2 N, lng 34.4–55.7 E); a precise
-- border check, opt-in/revocation, and retention are still open decisions.
CREATE TABLE IF NOT EXISTS public.location_reports (
  id           bigint        GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      uuid          NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  trip_id      uuid          REFERENCES public.trips (id) ON DELETE SET NULL,
  latitude     numeric(9,6)  NOT NULL CHECK (latitude BETWEEN 16.0 AND 32.2),
  longitude    numeric(9,6)  NOT NULL CHECK (longitude BETWEEN 34.4 AND 55.7),
  accuracy_m   numeric(8,1)  CHECK (accuracy_m IS NULL OR accuracy_m >= 0),
  recorded_at  timestamptz   NOT NULL,
  received_at  timestamptz   NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS location_reports_user_idx ON public.location_reports (user_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS location_reports_trip_idx ON public.location_reports (trip_id, recorded_at) WHERE trip_id IS NOT NULL;

-- ── Saved items (bookmarks) ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.saved_items (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  entity_type  text        NOT NULL CHECK (entity_type IN ('branch', 'vehicle', 'maintenance_card', 'trip', 'support_ticket')),
  entity_id    uuid        NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT saved_items_unique UNIQUE (user_id, entity_type, entity_id)
);

-- ── Communication ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.conversations (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  subject          text        CHECK (subject IS NULL OR char_length(subject) <= 200),
  branch_id        uuid        REFERENCES public.branches (id) ON DELETE SET NULL,
  created_by       uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at       timestamptz NOT NULL DEFAULT now(),
  last_message_at  timestamptz
);
CREATE INDEX IF NOT EXISTS conversations_last_message_idx ON public.conversations (last_message_at DESC NULLS LAST);

CREATE TABLE IF NOT EXISTS public.conversation_participants (
  conversation_id  uuid        NOT NULL REFERENCES public.conversations (id) ON DELETE CASCADE,
  user_id          uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  joined_at        timestamptz NOT NULL DEFAULT now(),
  last_read_at     timestamptz,
  PRIMARY KEY (conversation_id, user_id)
);
CREATE INDEX IF NOT EXISTS conversation_participants_user_idx ON public.conversation_participants (user_id);

CREATE TABLE IF NOT EXISTS public.messages (
  id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id  uuid        NOT NULL REFERENCES public.conversations (id) ON DELETE CASCADE,
  sender_id        uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  body             text        NOT NULL CHECK (char_length(btrim(body)) BETWEEN 1 AND 4000),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS messages_conversation_idx ON public.messages (conversation_id, created_at);

-- Keeps conversations.last_message_at in step for the conversation list order.
CREATE OR REPLACE FUNCTION public.messages_touch_conversation()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  UPDATE public.conversations
  SET last_message_at = greatest(coalesce(last_message_at, NEW.created_at), NEW.created_at)
  WHERE id = NEW.conversation_id;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER messages_touch_conversation
  AFTER INSERT ON public.messages FOR EACH ROW EXECUTE FUNCTION public.messages_touch_conversation();

-- ── Technical support ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.support_tickets (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by   uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  subject      text        NOT NULL CHECK (char_length(btrim(subject)) BETWEEN 2 AND 200),
  description  text        NOT NULL CHECK (char_length(btrim(description)) BETWEEN 2 AND 4000),
  status       text        NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_by    uuid        REFERENCES auth.users (id) ON DELETE RESTRICT,
  closed_at    timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT support_tickets_closed_pair CHECK ((status = 'closed') = (closed_at IS NOT NULL AND closed_by IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS support_tickets_open_idx ON public.support_tickets (created_at) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS support_tickets_creator_idx ON public.support_tickets (created_by, created_at DESC);
CREATE OR REPLACE TRIGGER support_tickets_set_updated_at
  BEFORE UPDATE ON public.support_tickets FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ── Reports: per-branch summary for the Branches table and Dashboard ────────
-- Counts and SAR sums only. "Delayed" and "completion %" are not computed:
-- their definitions are open (a waiting card with a valid reason is not delayed).
CREATE OR REPLACE VIEW public.branch_operational_summary
WITH (security_invoker = true) AS
SELECT
  b.id                                                           AS branch_id,
  b.name,
  b.region,
  b.status,
  count(DISTINCT v.id)                                           AS vehicles,
  count(DISTINCT v.id) FILTER (WHERE v.status = 'operational')    AS operational_vehicles,
  count(DISTINCT v.id) FILTER (WHERE v.status = 'in_maintenance') AS in_maintenance_vehicles,
  count(DISTINCT v.id) FILTER (WHERE v.status = 'needs_follow_up') AS needs_follow_up_vehicles,
  coalesce(c.open_cards, 0)                                      AS open_cards,
  coalesce(c.overdue_open_cards, 0)                              AS overdue_open_cards,
  c.estimated_cost_sar,
  c.paid_sar
FROM public.branches b
LEFT JOIN public.vehicles v ON v.branch_id = b.id
LEFT JOIN (
  SELECT branch_id,
         count(*) FILTER (WHERE status = 'open')                       AS open_cards,
         count(*) FILTER (WHERE status = 'open' AND due_at < now())    AS overdue_open_cards,
         sum(estimated_cost_sar)                                       AS estimated_cost_sar,
         sum(paid_sar)                                                 AS paid_sar
  FROM public.maintenance_cards
  GROUP BY branch_id
) c ON c.branch_id = b.id
GROUP BY b.id, b.name, b.region, b.status, c.open_cards, c.overdue_open_cards, c.estimated_cost_sar, c.paid_sar;

-- ── Access: server only ─────────────────────────────────────────────────────
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'maintenance_centers', 'vehicles', 'vehicle_supervisor_assignments', 'maintenance_cards',
    'maintenance_tasks', 'notifications', 'trips', 'location_reports', 'saved_items',
    'conversations', 'conversation_participants', 'messages', 'support_tickets'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON public.%I TO service_role', t);
  END LOOP;
END;
$$;

-- Reassignment history is append-only.
REVOKE UPDATE, DELETE ON public.vehicle_supervisor_assignments FROM service_role;
GRANT USAGE, SELECT ON SEQUENCE public.location_reports_id_seq TO service_role;

REVOKE ALL ON public.branch_operational_summary FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.branch_operational_summary TO service_role;

REVOKE ALL ON FUNCTION public.maintenance_cards_guard_close() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.maintenance_tasks_guard_closed_card() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.messages_touch_conversation() FROM PUBLIC, anon, authenticated;

COMMIT;

-- Rollback (drops these tables and all their data; branches and their 11 rows stay):
--   BEGIN;
--   DROP VIEW public.branch_operational_summary;
--   DROP TABLE public.support_tickets, public.messages, public.conversation_participants,
--     public.conversations, public.saved_items, public.location_reports, public.trips,
--     public.notifications, public.maintenance_tasks, public.maintenance_cards,
--     public.vehicle_supervisor_assignments, public.vehicles;
--   ALTER TABLE public.branches DROP COLUMN maintenance_center_id, DROP COLUMN supervisor_id;
--   DROP TABLE public.maintenance_centers;
--   DROP FUNCTION public.messages_touch_conversation(), public.maintenance_tasks_guard_closed_card(),
--     public.maintenance_cards_guard_close();
--   COMMIT;
