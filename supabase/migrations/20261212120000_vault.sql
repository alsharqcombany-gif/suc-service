-- Vault (الخزنة): the organization's money ledger, Admin only.
--
-- Requested by the user on 2026-12-12. User decisions:
--   * One Admin page, "Vault", the central record of the organization's funds:
--     current balance, deposits (money in), expenses (money out), funds
--     allocated to an employee or a branch, remaining balance, and the full
--     history. Admin and Developer record transactions; nobody else sees them.
--   * An allocation to an employee or a branch is deducted from the balance at
--     once and records which funds (source) and what for (purpose). There is
--     no custody settlement or return flow.
--   * Append-only: a transaction is never edited or deleted. A mistake is
--     corrected by a reversal entry that points to the original and states the
--     reason; each transaction can be reversed once, a reversal never.
--   * An expense may be linked to a maintenance card: its amount is added to
--     the card's `paid_sar` (and taken off again if the expense is reversed),
--     so Reports and the dashboard show real payments.
--   Every transaction records its source, purpose, date, amount, and the
--   account that recorded it (the person responsible).
--
-- Contents:
--   1. vault_transactions (server-only, append-only). The number and the
--      running balance (`balance_after`) are assigned under a table-wide lock,
--      so concurrent inserts are serialized and the balance can never go
--      below zero. `request_id` makes a retried submission a no-op.
--   2. Card payment sync: expense (and its reversal) → maintenance_cards.paid_sar,
--      in the same transaction. A paid-only change keeps the card's updated_at,
--      so a payment does not hide a stalled card from the 4-day alert.
--   3. vault_summary() and vault_allocation_totals(): totals net of reversals.
--
-- Access model as elsewhere: RLS forced, no policies, service_role only
-- (SELECT, INSERT; no UPDATE/DELETE/TRUNCATE); the app authorizes
-- `vault:manage` (Admin, Developer). No CHECK constraint calls a function.
--
-- Requires 20261206310000 (maintenance_cards.card_number). Apply BEFORE
-- deploying the app version that uses the table. Safe to re-run.
-- Rollback: end of file.

BEGIN;

-- ── 1. Transactions ─────────────────────────────────────────────────────────
CREATE SEQUENCE IF NOT EXISTS public.vault_transaction_number_seq START WITH 1001;
REVOKE ALL ON SEQUENCE public.vault_transaction_number_seq FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.vault_transactions (
  id                   uuid          PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Assigned by the insert trigger under the lock (VT-1001, …): number order is balance order.
  number               bigint        NOT NULL UNIQUE,
  request_id           uuid          NOT NULL UNIQUE,
  kind                 text          NOT NULL CHECK (kind IN ('deposit', 'expense', 'allocation', 'reversal')),
  direction            text          NOT NULL CHECK (direction IN ('in', 'out')),
  amount_sar           numeric(14,2) NOT NULL CHECK (amount_sar > 0 AND amount_sar <= 100000000),
  -- The date the money moved (Riyadh calendar day), as stated by the recorder.
  occurred_on          date          NOT NULL CHECK (occurred_on >= DATE '2000-01-01'),
  source               text          NOT NULL CHECK (char_length(source) BETWEEN 2 AND 200 AND source = btrim(source)),
  purpose              text          NOT NULL CHECK (char_length(purpose) BETWEEN 2 AND 1000 AND purpose = btrim(purpose)),
  reference            text          CHECK (reference IS NULL OR (char_length(reference) BETWEEN 1 AND 100 AND reference = btrim(reference))),
  recipient_user_id    uuid          REFERENCES auth.users (id) ON DELETE RESTRICT,
  recipient_branch_id  uuid          REFERENCES public.branches (id) ON DELETE RESTRICT,
  maintenance_card_id  uuid          REFERENCES public.maintenance_cards (id) ON DELETE RESTRICT,
  reverses_id          uuid          UNIQUE REFERENCES public.vault_transactions (id) ON DELETE RESTRICT,
  reversed_kind        text          CHECK (reversed_kind IS NULL OR reversed_kind IN ('deposit', 'expense', 'allocation')),
  balance_after        numeric(16,2) NOT NULL CHECK (balance_after >= 0),
  recorded_by          uuid          NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at           timestamptz   NOT NULL DEFAULT now(),
  CONSTRAINT vault_transactions_shape CHECK (
    CASE kind
      WHEN 'deposit' THEN direction = 'in' AND recipient_user_id IS NULL AND recipient_branch_id IS NULL AND maintenance_card_id IS NULL AND reverses_id IS NULL AND reversed_kind IS NULL
      WHEN 'expense' THEN direction = 'out' AND recipient_user_id IS NULL AND recipient_branch_id IS NULL AND reverses_id IS NULL AND reversed_kind IS NULL
      WHEN 'allocation' THEN direction = 'out' AND num_nonnulls(recipient_user_id, recipient_branch_id) = 1 AND maintenance_card_id IS NULL AND reverses_id IS NULL AND reversed_kind IS NULL
      ELSE reverses_id IS NOT NULL AND reversed_kind IS NOT NULL AND direction = CASE reversed_kind WHEN 'deposit' THEN 'out' ELSE 'in' END
    END
  )
);
CREATE INDEX IF NOT EXISTS vault_transactions_occurred_idx ON public.vault_transactions (occurred_on DESC, number DESC);
CREATE INDEX IF NOT EXISTS vault_transactions_kind_idx ON public.vault_transactions (kind, number DESC);
CREATE INDEX IF NOT EXISTS vault_transactions_user_idx ON public.vault_transactions (recipient_user_id) WHERE recipient_user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS vault_transactions_branch_idx ON public.vault_transactions (recipient_branch_id) WHERE recipient_branch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS vault_transactions_card_idx ON public.vault_transactions (maintenance_card_id) WHERE maintenance_card_id IS NOT NULL;

-- On insert: serialize, fill the derived fields, and keep the balance ≥ 0.
CREATE OR REPLACE FUNCTION public.vault_transactions_guard_insert()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_original public.vault_transactions%ROWTYPE;
  v_previous numeric(16,2);
BEGIN
  -- One writer at a time: the number and the running balance follow commit order.
  PERFORM pg_advisory_xact_lock(hashtext('public.vault_transactions'));

  IF NEW.kind = 'reversal' THEN
    IF NEW.reverses_id IS NULL THEN
      RAISE EXCEPTION 'suc:not_found' USING ERRCODE = 'check_violation';
    END IF;
    SELECT * INTO v_original FROM public.vault_transactions WHERE id = NEW.reverses_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'suc:not_found' USING ERRCODE = 'check_violation';
    END IF;
    IF v_original.kind = 'reversal' THEN
      RAISE EXCEPTION 'suc:reversal_of_reversal' USING ERRCODE = 'check_violation';
    END IF;
    IF EXISTS (SELECT 1 FROM public.vault_transactions WHERE reverses_id = v_original.id) THEN
      RAISE EXCEPTION 'suc:already_reversed' USING ERRCODE = 'check_violation';
    END IF;
    -- What is reversed is always the original, whatever the request said.
    NEW.amount_sar := v_original.amount_sar;
    NEW.reversed_kind := v_original.kind;
    NEW.direction := CASE v_original.kind WHEN 'deposit' THEN 'out' ELSE 'in' END;
    NEW.recipient_user_id := v_original.recipient_user_id;
    NEW.recipient_branch_id := v_original.recipient_branch_id;
    NEW.maintenance_card_id := v_original.maintenance_card_id;
  ELSE
    NEW.reverses_id := NULL;
    NEW.reversed_kind := NULL;
    NEW.direction := CASE NEW.kind WHEN 'deposit' THEN 'in' ELSE 'out' END;
  END IF;

  IF NEW.occurred_on > (now() AT TIME ZONE 'Asia/Riyadh')::date THEN
    RAISE EXCEPTION 'suc:future_date' USING ERRCODE = 'check_violation';
  END IF;

  SELECT t.balance_after INTO v_previous FROM public.vault_transactions t ORDER BY t.number DESC LIMIT 1;
  NEW.balance_after := coalesce(v_previous, 0) + CASE NEW.direction WHEN 'in' THEN NEW.amount_sar ELSE -NEW.amount_sar END;
  IF NEW.balance_after < 0 THEN
    RAISE EXCEPTION 'suc:insufficient_balance' USING ERRCODE = 'check_violation';
  END IF;

  NEW.number := nextval('public.vault_transaction_number_seq');
  NEW.created_at := now();
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER vault_transactions_guard_insert
  BEFORE INSERT ON public.vault_transactions
  FOR EACH ROW EXECUTE FUNCTION public.vault_transactions_guard_insert();
REVOKE ALL ON FUNCTION public.vault_transactions_guard_insert() FROM PUBLIC, anon, authenticated;

-- Append-only, even for the service role.
CREATE OR REPLACE FUNCTION public.vault_transactions_append_only()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  RAISE EXCEPTION 'suc:append_only' USING ERRCODE = 'check_violation';
END;
$$;
CREATE OR REPLACE TRIGGER vault_transactions_append_only
  BEFORE UPDATE OR DELETE ON public.vault_transactions
  FOR EACH ROW EXECUTE FUNCTION public.vault_transactions_append_only();
REVOKE ALL ON FUNCTION public.vault_transactions_append_only() FROM PUBLIC, anon, authenticated;

ALTER TABLE public.vault_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vault_transactions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.vault_transactions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.vault_transactions TO service_role;
REVOKE UPDATE, DELETE, TRUNCATE, TRIGGER, REFERENCES ON public.vault_transactions FROM service_role;
GRANT USAGE ON SEQUENCE public.vault_transaction_number_seq TO service_role;

-- ── 2. Card payments ────────────────────────────────────────────────────────
-- Runs as the inserting role (service_role), which already updates cards.
CREATE OR REPLACE FUNCTION public.vault_transactions_sync_card_paid()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.maintenance_card_id IS NULL THEN
    RETURN NULL;
  END IF;
  IF NEW.kind = 'expense' THEN
    UPDATE public.maintenance_cards SET paid_sar = paid_sar + NEW.amount_sar WHERE id = NEW.maintenance_card_id;
  ELSIF NEW.kind = 'reversal' AND NEW.reversed_kind = 'expense' THEN
    UPDATE public.maintenance_cards SET paid_sar = paid_sar - NEW.amount_sar WHERE id = NEW.maintenance_card_id;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'suc:card_not_found' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$;
CREATE OR REPLACE TRIGGER vault_transactions_sync_card_paid
  AFTER INSERT ON public.vault_transactions
  FOR EACH ROW EXECUTE FUNCTION public.vault_transactions_sync_card_paid();
REVOKE ALL ON FUNCTION public.vault_transactions_sync_card_paid() FROM PUBLIC, anon, authenticated;

-- A change of paid_sar alone is a payment, not maintenance activity: keep
-- updated_at (fires after maintenance_cards_set_updated_at, alphabetical order).
CREATE OR REPLACE FUNCTION public.maintenance_cards_vault_paid_keeps_updated_at()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.paid_sar IS DISTINCT FROM OLD.paid_sar
     AND (to_jsonb(NEW) - 'paid_sar' - 'updated_at') = (to_jsonb(OLD) - 'paid_sar' - 'updated_at') THEN
    NEW.updated_at := OLD.updated_at;
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER maintenance_cards_vault_paid_keeps_updated_at
  BEFORE UPDATE ON public.maintenance_cards
  FOR EACH ROW EXECUTE FUNCTION public.maintenance_cards_vault_paid_keeps_updated_at();
REVOKE ALL ON FUNCTION public.maintenance_cards_vault_paid_keeps_updated_at() FROM PUBLIC, anon, authenticated;

-- ── 3. Totals ───────────────────────────────────────────────────────────────
-- Totals net of reversals. The balance is the latest running balance.
CREATE OR REPLACE FUNCTION public.vault_summary()
RETURNS TABLE (balance numeric, deposits numeric, expenses numeric, allocations numeric, transactions bigint, reversals bigint, last_recorded_at timestamptz)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT
    coalesce((SELECT t.balance_after FROM public.vault_transactions t ORDER BY t.number DESC LIMIT 1), 0),
    coalesce(sum(amount_sar) FILTER (WHERE kind = 'deposit'), 0) - coalesce(sum(amount_sar) FILTER (WHERE reversed_kind = 'deposit'), 0),
    coalesce(sum(amount_sar) FILTER (WHERE kind = 'expense'), 0) - coalesce(sum(amount_sar) FILTER (WHERE reversed_kind = 'expense'), 0),
    coalesce(sum(amount_sar) FILTER (WHERE kind = 'allocation'), 0) - coalesce(sum(amount_sar) FILTER (WHERE reversed_kind = 'allocation'), 0),
    count(*) FILTER (WHERE kind <> 'reversal'),
    count(*) FILTER (WHERE kind = 'reversal'),
    max(created_at)
  FROM public.vault_transactions;
$$;
REVOKE ALL ON FUNCTION public.vault_summary() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.vault_summary() TO service_role;

-- Net amount allocated to each employee or branch (reversed allocations excluded).
CREATE OR REPLACE FUNCTION public.vault_allocation_totals()
RETURNS TABLE (recipient_user_id uuid, recipient_branch_id uuid, amount numeric, allocations bigint, last_occurred_on date)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT a.recipient_user_id, a.recipient_branch_id, sum(a.amount_sar), count(*), max(a.occurred_on)
  FROM public.vault_transactions a
  WHERE a.kind = 'allocation'
    AND NOT EXISTS (SELECT 1 FROM public.vault_transactions r WHERE r.reverses_id = a.id)
  GROUP BY a.recipient_user_id, a.recipient_branch_id
  ORDER BY sum(a.amount_sar) DESC;
$$;
REVOKE ALL ON FUNCTION public.vault_allocation_totals() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.vault_allocation_totals() TO service_role;

COMMIT;

-- Rollback (every Vault transaction is lost; card paid_sar keeps the amounts
-- the Vault added; subtract them first if they must go):
--   BEGIN;
--   UPDATE public.maintenance_cards c SET paid_sar = c.paid_sar - s.net
--     FROM (SELECT maintenance_card_id, sum(CASE kind WHEN 'expense' THEN amount_sar ELSE -amount_sar END) AS net
--           FROM public.vault_transactions WHERE maintenance_card_id IS NOT NULL
--             AND (kind = 'expense' OR reversed_kind = 'expense') GROUP BY maintenance_card_id) s
--     WHERE c.id = s.maintenance_card_id;
--   DROP TRIGGER maintenance_cards_vault_paid_keeps_updated_at ON public.maintenance_cards;
--   DROP FUNCTION public.maintenance_cards_vault_paid_keeps_updated_at();
--   DROP FUNCTION public.vault_allocation_totals();
--   DROP FUNCTION public.vault_summary();
--   DROP TABLE public.vault_transactions;
--   DROP FUNCTION public.vault_transactions_sync_card_paid();
--   DROP FUNCTION public.vault_transactions_append_only();
--   DROP FUNCTION public.vault_transactions_guard_insert();
--   DROP SEQUENCE public.vault_transaction_number_seq;
--   COMMIT;
