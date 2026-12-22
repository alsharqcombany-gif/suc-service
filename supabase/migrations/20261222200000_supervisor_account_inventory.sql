-- Maintenance Supervisor bank account (حسابي البنكي) and branch inventory (المخزون).
--
-- Requested by the user on 2026-12-22. User decisions:
--   * Only the Maintenance Supervisor holds an account. They link their bank
--     account once (bank name + last 4 digits); the system gives them a private
--     address their phone forwards the bank's text messages to (an SMS
--     forwarder on Android, a Shortcuts automation on iPhone). No contract with
--     a bank or open-banking provider is needed. A message can also be pasted.
--   * Money in (a transfer for maintenance) raises the balance at once; money
--     out (a purchase or withdrawal) lowers it at once. Both are heard (urgent
--     notification) by the supervisor and by every Admin.
--   * A spending entry takes a photo of the invoice and what it was for: a
--     maintenance card (its paid total follows, so Reports and the dashboard
--     show it), spare parts (optionally added to the branch inventory), or
--     something else. Cash spending is recorded by hand with its invoice.
--   * Spending is deducted at once, no approval; the Admin can reverse any
--     entry with a reason (it stays listed, out of every total).
--   * Inventory belongs to the branch and lives in its supervisor's pages; the
--     Admin sees every branch's inventory read-only. Using a part may name a
--     maintenance card of the branch (optional).
--
-- Contents:
--   1. supervisor_bank_links: one per supervisor; only a SHA-256 of the
--      private address token is stored. A text naming another account or
--      card of the same bank is ignored: only the linked account counts.
--   2. supervisor_wallet_entries: the account's movements. Amount, direction,
--      time and the bank text never change (trigger); only the purpose, card,
--      invoice and the Admin's reversal are set later. Never deleted.
--      Card paid sync: spending linked to a card adds to its `paid_sar`
--      (removed again on reversal or relinking), like Vault expenses.
--   3. supervisor_bank_messages: what arrived and what became of it (for the
--      supervisor's "last messages" and the per-link rate limit). The text is
--      kept only when it could not be read (never for one-time codes).
--   4. inventory_items / inventory_movements: quantities follow the movements
--      under a row lock and never go below zero; movements are append-only.
--   5. notifications: category 'finance', entity types 'wallet_entry'
--      and 'inventory_item'.
--   6. supervisor_wallet_totals(from, to): received, spent (by purpose), and
--      entries still missing an invoice, per supervisor.
--   7. Live updates (only when 20261221210000 is applied: `live_send` exists).
--   8. Private bucket 'wallet-invoices' (5 MB, JPEG). Invoices are financial
--      records: NOT part of the 90-day image retention.
--
-- Access model as elsewhere: RLS forced, no policies, service_role only; the
-- app authorizes `wallet:own`, `wallet:review`, `inventory:manage`,
-- `inventory:view`. Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Bank links ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.supervisor_bank_links (
  user_id          uuid        PRIMARY KEY REFERENCES auth.users (id) ON DELETE CASCADE,
  bank_name        text        NOT NULL CHECK (char_length(bank_name) BETWEEN 2 AND 80 AND bank_name = btrim(bank_name)),
  account_last4    text        NOT NULL CHECK (account_last4 ~ '^[0-9]{4}$'),
  -- A purchase text names the card (mada) rather than the account: optional.
  card_last4       text        CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$'),
  -- SHA-256 (hex) of the private address token; the token itself is shown once.
  token_hash       text        NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  linked_at        timestamptz NOT NULL DEFAULT now(),
  last_message_at  timestamptz
);
ALTER TABLE public.supervisor_bank_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supervisor_bank_links FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.supervisor_bank_links FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.supervisor_bank_links TO service_role;

-- ── 2. Account entries ──────────────────────────────────────────────────────
CREATE SEQUENCE IF NOT EXISTS public.supervisor_wallet_entry_number_seq START WITH 1001;
REVOKE ALL ON SEQUENCE public.supervisor_wallet_entry_number_seq FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SEQUENCE public.supervisor_wallet_entry_number_seq TO service_role;

CREATE TABLE IF NOT EXISTS public.supervisor_wallet_entries (
  id                   uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Assigned by the insert trigger (SA-1001, …).
  number               bigint        NOT NULL UNIQUE,
  user_id              uuid          NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  -- The supervisor's server-held branch when the entry was recorded.
  branch_id            uuid          REFERENCES public.branches (id) ON DELETE RESTRICT,
  direction            text          NOT NULL CHECK (direction IN ('in', 'out')),
  amount_sar           numeric(14,2) NOT NULL CHECK (amount_sar > 0 AND amount_sar <= 100000000),
  occurred_at          timestamptz   NOT NULL,
  -- bank_sms: forwarded by the phone; pasted: a bank text pasted on the page; manual: cash spending.
  origin               text          NOT NULL CHECK (origin IN ('bank_sms', 'pasted', 'manual')),
  -- One entry per bank text (hash of the normalized text) or per manual request id.
  dedupe_key           text          NOT NULL CHECK (char_length(dedupe_key) BETWEEN 8 AND 100),
  bank_reference       text          CHECK (bank_reference IS NULL OR char_length(bank_reference) BETWEEN 1 AND 100),
  counterparty         text          CHECK (counterparty IS NULL OR char_length(counterparty) BETWEEN 1 AND 200),
  message_text         text          CHECK (message_text IS NULL OR char_length(message_text) <= 2000),
  category             text          CHECK (category IS NULL OR category IN ('maintenance_card', 'spare_parts', 'other')),
  maintenance_card_id  uuid          REFERENCES public.maintenance_cards (id) ON DELETE RESTRICT,
  description          text          CHECK (description IS NULL OR (char_length(description) BETWEEN 2 AND 1000 AND description = btrim(description))),
  invoice_path         text          CHECK (invoice_path IS NULL OR char_length(invoice_path) BETWEEN 10 AND 300),
  classified_at        timestamptz,
  reversed_at          timestamptz,
  reversed_by          uuid          REFERENCES auth.users (id) ON DELETE RESTRICT,
  reverse_reason       text          CHECK (reverse_reason IS NULL OR (char_length(reverse_reason) BETWEEN 2 AND 1000 AND reverse_reason = btrim(reverse_reason))),
  created_at           timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT supervisor_wallet_entries_dedupe UNIQUE (user_id, dedupe_key),
  -- A purpose belongs to spending; a card only with the card purpose.
  CONSTRAINT supervisor_wallet_entries_category CHECK (
    (direction = 'out' OR category IS NULL)
    AND ((category = 'maintenance_card') = (maintenance_card_id IS NOT NULL))
  ),
  -- Cash spending is recorded complete: purpose, description and invoice; money in only from the bank.
  CONSTRAINT supervisor_wallet_entries_manual CHECK (
    origin <> 'manual' OR (direction = 'out' AND category IS NOT NULL AND description IS NOT NULL AND invoice_path IS NOT NULL)
  ),
  CONSTRAINT supervisor_wallet_entries_bank_text CHECK ((origin = 'manual') = (message_text IS NULL)),
  CONSTRAINT supervisor_wallet_entries_reversal CHECK (
    (reversed_at IS NULL AND reversed_by IS NULL AND reverse_reason IS NULL)
    OR (reversed_at IS NOT NULL AND reversed_by IS NOT NULL AND reverse_reason IS NOT NULL)
  )
);
CREATE INDEX IF NOT EXISTS supervisor_wallet_entries_user_idx ON public.supervisor_wallet_entries (user_id, occurred_at DESC, number DESC);
CREATE INDEX IF NOT EXISTS supervisor_wallet_entries_occurred_idx ON public.supervisor_wallet_entries (occurred_at DESC, number DESC);
CREATE INDEX IF NOT EXISTS supervisor_wallet_entries_card_idx ON public.supervisor_wallet_entries (maintenance_card_id) WHERE maintenance_card_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS supervisor_wallet_entries_open_idx ON public.supervisor_wallet_entries (user_id)
  WHERE direction = 'out' AND reversed_at IS NULL AND (category IS NULL OR invoice_path IS NULL);

-- What was received from the bank never changes; a reversal is final; never deleted.
CREATE OR REPLACE FUNCTION public.supervisor_wallet_entries_guard()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'suc:append_only' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.number := nextval('public.supervisor_wallet_entry_number_seq');
    NEW.created_at := now();
    NEW.reversed_at := NULL;
    NEW.reversed_by := NULL;
    NEW.reverse_reason := NULL;
    IF NEW.occurred_at > now() + interval '10 minutes' THEN
      RAISE EXCEPTION 'suc:future_date' USING ERRCODE = 'check_violation';
    END IF;
    NEW.classified_at := CASE WHEN NEW.category IS NOT NULL THEN now() ELSE NULL END;
    RETURN NEW;
  END IF;
  IF (to_jsonb(NEW) - ARRAY['category', 'maintenance_card_id', 'description', 'invoice_path', 'classified_at', 'reversed_at', 'reversed_by', 'reverse_reason'])
     IS DISTINCT FROM (to_jsonb(OLD) - ARRAY['category', 'maintenance_card_id', 'description', 'invoice_path', 'classified_at', 'reversed_at', 'reversed_by', 'reverse_reason']) THEN
    RAISE EXCEPTION 'suc:immutable' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.reversed_at IS NOT NULL THEN
    RAISE EXCEPTION 'suc:already_reversed' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.reversed_at IS NOT NULL THEN
    -- Reversing changes nothing else.
    IF (NEW.category, NEW.maintenance_card_id, NEW.description, NEW.invoice_path) IS DISTINCT FROM (OLD.category, OLD.maintenance_card_id, OLD.description, OLD.invoice_path) THEN
      RAISE EXCEPTION 'suc:immutable' USING ERRCODE = 'check_violation';
    END IF;
    NEW.reversed_at := now();
    NEW.classified_at := OLD.classified_at;
    RETURN NEW;
  END IF;
  NEW.classified_at := CASE WHEN NEW.category IS NOT NULL THEN now() ELSE NULL END;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS supervisor_wallet_entries_guard ON public.supervisor_wallet_entries;
CREATE TRIGGER supervisor_wallet_entries_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.supervisor_wallet_entries
  FOR EACH ROW EXECUTE FUNCTION public.supervisor_wallet_entries_guard();
REVOKE ALL ON FUNCTION public.supervisor_wallet_entries_guard() FROM PUBLIC, anon, authenticated;

-- Spending linked to a card counts as paid on that card (as a Vault expense does).
CREATE OR REPLACE FUNCTION public.supervisor_wallet_entries_sync_card_paid()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_old_card uuid;
  v_old_amount numeric(14,2) := 0;
  v_new_card uuid;
  v_new_amount numeric(14,2) := 0;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.direction = 'out' AND OLD.reversed_at IS NULL AND OLD.maintenance_card_id IS NOT NULL THEN
    v_old_card := OLD.maintenance_card_id;
    v_old_amount := OLD.amount_sar;
  END IF;
  IF NEW.direction = 'out' AND NEW.reversed_at IS NULL AND NEW.maintenance_card_id IS NOT NULL THEN
    v_new_card := NEW.maintenance_card_id;
    v_new_amount := NEW.amount_sar;
  END IF;
  IF v_old_card IS NOT DISTINCT FROM v_new_card AND v_old_amount = v_new_amount THEN
    RETURN NULL;
  END IF;
  IF v_old_card IS NOT NULL THEN
    UPDATE public.maintenance_cards SET paid_sar = paid_sar - v_old_amount WHERE id = v_old_card;
  END IF;
  IF v_new_card IS NOT NULL THEN
    UPDATE public.maintenance_cards SET paid_sar = paid_sar + v_new_amount WHERE id = v_new_card;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'suc:card_not_found' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS supervisor_wallet_entries_sync_card_paid ON public.supervisor_wallet_entries;
CREATE TRIGGER supervisor_wallet_entries_sync_card_paid
  AFTER INSERT OR UPDATE ON public.supervisor_wallet_entries
  FOR EACH ROW EXECUTE FUNCTION public.supervisor_wallet_entries_sync_card_paid();
REVOKE ALL ON FUNCTION public.supervisor_wallet_entries_sync_card_paid() FROM PUBLIC, anon, authenticated;

ALTER TABLE public.supervisor_wallet_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supervisor_wallet_entries FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.supervisor_wallet_entries FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.supervisor_wallet_entries TO service_role;
REVOKE DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.supervisor_wallet_entries FROM service_role;

-- ── 3. Received messages ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.supervisor_bank_messages (
  id           uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  received_at  timestamptz NOT NULL DEFAULT now(),
  via          text        NOT NULL CHECK (via IN ('bank_sms', 'pasted')),
  outcome      text        NOT NULL CHECK (outcome IN ('recorded', 'duplicate', 'ignored', 'unreadable')),
  entry_id     uuid        REFERENCES public.supervisor_wallet_entries (id) ON DELETE SET NULL,
  -- Only for a text that could not be read, so the supervisor can see it.
  body         text        CHECK (body IS NULL OR char_length(body) <= 2000),
  CONSTRAINT supervisor_bank_messages_body CHECK (body IS NULL OR outcome = 'unreadable')
);
CREATE INDEX IF NOT EXISTS supervisor_bank_messages_user_idx ON public.supervisor_bank_messages (user_id, received_at DESC);
ALTER TABLE public.supervisor_bank_messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.supervisor_bank_messages FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.supervisor_bank_messages FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON public.supervisor_bank_messages TO service_role;

-- ── 4. Inventory ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.inventory_items (
  id             uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  branch_id      uuid          NOT NULL REFERENCES public.branches (id) ON DELETE RESTRICT,
  name           text          NOT NULL CHECK (char_length(name) BETWEEN 2 AND 120 AND name = btrim(name)),
  part_number    text          CHECK (part_number IS NULL OR (char_length(part_number) BETWEEN 1 AND 60 AND part_number = btrim(part_number))),
  unit           text          NOT NULL DEFAULT 'piece' CHECK (unit IN ('piece', 'set', 'liter', 'box', 'meter', 'kg')),
  -- Set only by movements (trigger below).
  quantity       numeric(12,2) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  unit_cost_sar  numeric(14,2) CHECK (unit_cost_sar IS NULL OR (unit_cost_sar >= 0 AND unit_cost_sar <= 10000000)),
  min_quantity   numeric(12,2) CHECK (min_quantity IS NULL OR (min_quantity >= 0 AND min_quantity <= 1000000)),
  created_by     uuid          NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at     timestamptz   NOT NULL DEFAULT now(),
  updated_at     timestamptz   NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS inventory_items_branch_name_uidx ON public.inventory_items (branch_id, lower(name), lower(coalesce(part_number, '')));
CREATE INDEX IF NOT EXISTS inventory_items_branch_idx ON public.inventory_items (branch_id, name);
CREATE OR REPLACE TRIGGER inventory_items_set_updated_at
  BEFORE UPDATE ON public.inventory_items FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE TABLE IF NOT EXISTS public.inventory_movements (
  id                   uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id           uuid          NOT NULL UNIQUE,
  item_id              uuid          NOT NULL REFERENCES public.inventory_items (id) ON DELETE RESTRICT,
  branch_id            uuid          NOT NULL REFERENCES public.branches (id) ON DELETE RESTRICT,
  kind                 text          NOT NULL CHECK (kind IN ('in', 'out')),
  quantity             numeric(12,2) NOT NULL CHECK (quantity > 0 AND quantity <= 1000000),
  quantity_after       numeric(12,2) NOT NULL CHECK (quantity_after >= 0),
  unit_cost_sar        numeric(14,2) CHECK (unit_cost_sar IS NULL OR (unit_cost_sar >= 0 AND unit_cost_sar <= 10000000)),
  maintenance_card_id  uuid          REFERENCES public.maintenance_cards (id) ON DELETE RESTRICT,
  wallet_entry_id      uuid          REFERENCES public.supervisor_wallet_entries (id) ON DELETE RESTRICT,
  note                 text          CHECK (note IS NULL OR (char_length(note) BETWEEN 1 AND 500 AND note = btrim(note))),
  actor_id             uuid          NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at           timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT inventory_movements_links CHECK (
    (kind = 'out' OR maintenance_card_id IS NULL) AND (kind = 'in' OR wallet_entry_id IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS inventory_movements_item_idx ON public.inventory_movements (item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS inventory_movements_branch_idx ON public.inventory_movements (branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS inventory_movements_card_idx ON public.inventory_movements (maintenance_card_id) WHERE maintenance_card_id IS NOT NULL;

-- On insert: lock the item, move its quantity (never below zero), copy its branch.
CREATE OR REPLACE FUNCTION public.inventory_movements_apply()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_item public.inventory_items%ROWTYPE;
  v_after numeric(12,2);
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'suc:append_only' USING ERRCODE = 'check_violation';
  END IF;
  SELECT * INTO v_item FROM public.inventory_items WHERE id = NEW.item_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'suc:not_found' USING ERRCODE = 'check_violation';
  END IF;
  v_after := v_item.quantity + CASE NEW.kind WHEN 'in' THEN NEW.quantity ELSE -NEW.quantity END;
  IF v_after < 0 THEN
    RAISE EXCEPTION 'suc:insufficient_stock' USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.maintenance_card_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM public.maintenance_cards c WHERE c.id = NEW.maintenance_card_id AND c.branch_id = v_item.branch_id) THEN
    RAISE EXCEPTION 'suc:card_other_branch' USING ERRCODE = 'check_violation';
  END IF;
  UPDATE public.inventory_items
     SET quantity = v_after,
         unit_cost_sar = CASE WHEN NEW.kind = 'in' AND NEW.unit_cost_sar IS NOT NULL THEN NEW.unit_cost_sar ELSE unit_cost_sar END
   WHERE id = v_item.id;
  NEW.branch_id := v_item.branch_id;
  NEW.quantity_after := v_after;
  NEW.created_at := now();
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS inventory_movements_apply ON public.inventory_movements;
CREATE TRIGGER inventory_movements_apply
  BEFORE INSERT OR UPDATE OR DELETE ON public.inventory_movements
  FOR EACH ROW EXECUTE FUNCTION public.inventory_movements_apply();
REVOKE ALL ON FUNCTION public.inventory_movements_apply() FROM PUBLIC, anon, authenticated;

-- An item's quantity changes only through a movement.
CREATE OR REPLACE FUNCTION public.inventory_items_guard_quantity()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.quantity := 0;
  ELSIF NEW.quantity IS DISTINCT FROM OLD.quantity AND pg_trigger_depth() < 2 THEN
    RAISE EXCEPTION 'suc:quantity_by_movement' USING ERRCODE = 'check_violation';
  ELSIF NEW.branch_id IS DISTINCT FROM OLD.branch_id THEN
    RAISE EXCEPTION 'suc:immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS inventory_items_guard_quantity ON public.inventory_items;
CREATE TRIGGER inventory_items_guard_quantity
  BEFORE INSERT OR UPDATE ON public.inventory_items
  FOR EACH ROW EXECUTE FUNCTION public.inventory_items_guard_quantity();
REVOKE ALL ON FUNCTION public.inventory_items_guard_quantity() FROM PUBLIC, anon, authenticated;

ALTER TABLE public.inventory_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_items FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.inventory_items FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.inventory_items TO service_role;
REVOKE DELETE, TRUNCATE ON public.inventory_items FROM service_role;
ALTER TABLE public.inventory_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_movements FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.inventory_movements FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.inventory_movements TO service_role;
REVOKE UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.inventory_movements FROM service_role;

-- ── 5. Notifications ────────────────────────────────────────────────────────
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_category_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_category_check CHECK (category IN ('maintenance', 'workshop', 'parts', 'trips', 'approvals', 'tasks', 'finance'));
ALTER TABLE public.notifications DROP CONSTRAINT IF EXISTS notifications_entity_type_check;
ALTER TABLE public.notifications
  ADD CONSTRAINT notifications_entity_type_check CHECK (entity_type IN ('branch', 'vehicle', 'maintenance_card', 'trip', 'support_ticket', 'assigned_task', 'wallet_entry', 'inventory_item'));

-- ── 6. Totals ───────────────────────────────────────────────────────────────
-- Per supervisor, entries with occurred_at in [p_from, p_to) (null = no bound); reversed entries excluded.
CREATE OR REPLACE FUNCTION public.supervisor_wallet_totals(p_from timestamptz DEFAULT NULL, p_to timestamptz DEFAULT NULL, p_user uuid DEFAULT NULL)
RETURNS TABLE (user_id uuid, received numeric, spent numeric, spent_cards numeric, spent_parts numeric, spent_other numeric, spent_unclassified numeric, entries bigint, needs_invoice bigint, reversed bigint, last_at timestamptz)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT
    e.user_id,
    coalesce(sum(e.amount_sar) FILTER (WHERE e.reversed_at IS NULL AND e.direction = 'in'), 0),
    coalesce(sum(e.amount_sar) FILTER (WHERE e.reversed_at IS NULL AND e.direction = 'out'), 0),
    coalesce(sum(e.amount_sar) FILTER (WHERE e.reversed_at IS NULL AND e.category = 'maintenance_card'), 0),
    coalesce(sum(e.amount_sar) FILTER (WHERE e.reversed_at IS NULL AND e.category = 'spare_parts'), 0),
    coalesce(sum(e.amount_sar) FILTER (WHERE e.reversed_at IS NULL AND e.category = 'other'), 0),
    coalesce(sum(e.amount_sar) FILTER (WHERE e.reversed_at IS NULL AND e.direction = 'out' AND e.category IS NULL), 0),
    count(*) FILTER (WHERE e.reversed_at IS NULL),
    count(*) FILTER (WHERE e.reversed_at IS NULL AND e.direction = 'out' AND (e.category IS NULL OR e.invoice_path IS NULL)),
    count(*) FILTER (WHERE e.reversed_at IS NOT NULL),
    max(e.occurred_at)
  FROM public.supervisor_wallet_entries e
  WHERE (p_from IS NULL OR e.occurred_at >= p_from)
    AND (p_to IS NULL OR e.occurred_at < p_to)
    AND (p_user IS NULL OR e.user_id = p_user)
  GROUP BY e.user_id;
$$;
REVOKE ALL ON FUNCTION public.supervisor_wallet_totals(timestamptz, timestamptz, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.supervisor_wallet_totals(timestamptz, timestamptz, uuid) TO service_role;

-- ── 7. Live updates ─────────────────────────────────────────────────────────
-- Uses the targeted signals of 20261221210000 (live_send). Without them the
-- pages refresh on their timers and the notifications still sound.
DO $$
BEGIN
  IF to_regprocedure('public.live_send(text, text, text, jsonb)') IS NULL THEN
    RAISE NOTICE 'live updates: 20261221210000 not applied, account and inventory signals skipped';
    RETURN;
  END IF;
  -- Area 'vault': the Admin role and the supervisor concerned.
  CREATE OR REPLACE TRIGGER live_signal_insert AFTER INSERT ON public.supervisor_wallet_entries
    FOR EACH ROW EXECUTE FUNCTION public.live_signal_row('vault', 'admin', '-', 'user_id');
  CREATE OR REPLACE TRIGGER live_signal_update AFTER UPDATE ON public.supervisor_wallet_entries
    FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION public.live_signal_row('vault', 'admin', '-', 'user_id');
  CREATE OR REPLACE TRIGGER live_signal_insert AFTER INSERT ON public.supervisor_bank_links
    FOR EACH ROW EXECUTE FUNCTION public.live_signal_row('vault', 'admin', '-', 'user_id');
  CREATE OR REPLACE TRIGGER live_signal_delete AFTER DELETE ON public.supervisor_bank_links
    FOR EACH ROW EXECUTE FUNCTION public.live_signal_row('vault', 'admin', '-', 'user_id');
  -- Area 'inventory': the Admin role and the item's branch (its supervisor).
  CREATE OR REPLACE TRIGGER live_signal_insert AFTER INSERT ON public.inventory_movements
    FOR EACH ROW EXECUTE FUNCTION public.live_signal_row('inventory', 'admin', 'branch');
  CREATE OR REPLACE TRIGGER live_signal_insert AFTER INSERT ON public.inventory_items
    FOR EACH ROW EXECUTE FUNCTION public.live_signal_row('inventory', 'admin', 'branch');
  CREATE OR REPLACE TRIGGER live_signal_update AFTER UPDATE ON public.inventory_items
    FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION public.live_signal_row('inventory', 'admin', 'branch');
END;
$$;

-- ── 8. Invoice photos ───────────────────────────────────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('wallet-invoices', 'wallet-invoices', false, 5242880, ARRAY['image/jpeg'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = 5242880, allowed_mime_types = ARRAY['image/jpeg'];

COMMIT;

-- Rollback (every account entry, message and inventory record is lost; card
-- paid_sar keeps the amounts card-linked spending added: subtract them first):
--   BEGIN;
--   UPDATE public.maintenance_cards c SET paid_sar = c.paid_sar - s.total
--     FROM (SELECT maintenance_card_id, sum(amount_sar) AS total FROM public.supervisor_wallet_entries
--           WHERE maintenance_card_id IS NOT NULL AND direction = 'out' AND reversed_at IS NULL GROUP BY maintenance_card_id) s
--     WHERE c.id = s.maintenance_card_id;
--   DELETE FROM public.notifications WHERE category = 'finance' OR entity_type IN ('wallet_entry', 'inventory_item');
--   ALTER TABLE public.notifications DROP CONSTRAINT notifications_category_check,
--     ADD CONSTRAINT notifications_category_check CHECK (category IN ('maintenance', 'workshop', 'parts', 'trips', 'approvals', 'tasks'));
--   ALTER TABLE public.notifications DROP CONSTRAINT notifications_entity_type_check,
--     ADD CONSTRAINT notifications_entity_type_check CHECK (entity_type IN ('branch', 'vehicle', 'maintenance_card', 'trip', 'support_ticket', 'assigned_task'));
--   DROP FUNCTION public.supervisor_wallet_totals(timestamptz, timestamptz, uuid);
--   DROP TABLE public.inventory_movements;
--   DROP TABLE public.inventory_items;
--   DROP FUNCTION public.inventory_movements_apply();
--   DROP FUNCTION public.inventory_items_guard_quantity();
--   DROP TABLE public.supervisor_bank_messages;
--   DROP TABLE public.supervisor_wallet_entries;
--   DROP FUNCTION public.supervisor_wallet_entries_sync_card_paid();
--   DROP FUNCTION public.supervisor_wallet_entries_guard();
--   DROP SEQUENCE public.supervisor_wallet_entry_number_seq;
--   DROP TABLE public.supervisor_bank_links;
--   -- Empty the bucket from the dashboard, then: DELETE FROM storage.buckets WHERE id = 'wallet-invoices';
--   COMMIT;
