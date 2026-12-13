-- Test / demo maintenance cards (user decision 2026-12-13): test cards stay
-- stored and reachable from their own pages, but are excluded from
-- production financial summaries and operational reports (Admin dashboard,
-- Follow-up dashboard, Reports, the Branches directory and its completion).
--
--   1. maintenance_cards.is_test (default false: every new card is real).
--   2. Marks the two E2E cards recorded on 2026-12-06 on vehicle "E2E 9999"
--      (#1002 "اختبار E2E: صوت في الفرامل الأمامية", #1003 "اختبار E2E:
--      الرحلة التلقائية"). Their updated_at is kept: marking is not activity.
--   3. branch_operational_summary counts only real cards (same columns).
--
-- Vault: paid_sar is still driven only by Vault expenses and their reversals
-- (20261212120000); nothing here moves money.
--
-- Apply BEFORE deploying the app version that reads is_test. Safe to re-run.
-- Rollback: end of file.

BEGIN;

ALTER TABLE public.maintenance_cards
  ADD COLUMN IF NOT EXISTS is_test boolean NOT NULL DEFAULT false;

-- Keep updated_at: only the marker changes.
ALTER TABLE public.maintenance_cards DISABLE TRIGGER maintenance_cards_set_updated_at;
UPDATE public.maintenance_cards
   SET is_test = true
 WHERE id IN ('432d126f-a346-4f31-b29f-4cfd058d3623', 'd54c09de-c03d-4243-87b1-3c49c9abf07c')
   AND is_test = false;
ALTER TABLE public.maintenance_cards ENABLE TRIGGER maintenance_cards_set_updated_at;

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
  WHERE NOT is_test
  GROUP BY branch_id
) c ON c.branch_id = b.id
GROUP BY b.id, b.name, b.region, b.status, c.open_cards, c.overdue_open_cards, c.estimated_cost_sar, c.paid_sar;

COMMIT;

-- Rollback (deploy the previous app version first):
--   BEGIN;
--   CREATE OR REPLACE VIEW public.branch_operational_summary … (as in 20261205220000, without WHERE NOT is_test);
--   ALTER TABLE public.maintenance_cards DROP COLUMN is_test;
--   COMMIT;
