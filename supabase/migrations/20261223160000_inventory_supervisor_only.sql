-- Branch inventory is the Maintenance Supervisor's only (user decision 2026-12-23).
--
-- Decided by the user: the Admin has no access to the inventory page; it is reserved exclusively for the
-- Maintenance Supervisor. The app no longer has an Admin inventory page or the `inventory:view` permission.
--
-- Here: the inventory live signals (20261222200000, section 7) stop going to the Admin role and go to the
-- item's branch only (its supervisor). The tables were already server-only (RLS forced, no grants); nothing
-- else in the database gives the Admin inventory data.
--
-- Requires 20261222200000 and the live signals of 20261221210000 (skipped with a notice without them).
-- Safe to re-run. Rollback: end of file.

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.live_send(text, text, text, jsonb)') IS NULL THEN
    RAISE NOTICE 'live updates: 20261221210000 not applied, inventory signals skipped';
    RETURN;
  END IF;
  -- Area 'inventory': the item's branch only (no role-wide signal).
  CREATE OR REPLACE TRIGGER live_signal_insert AFTER INSERT ON public.inventory_movements
    FOR EACH ROW EXECUTE FUNCTION public.live_signal_row('inventory', '', 'branch');
  CREATE OR REPLACE TRIGGER live_signal_insert AFTER INSERT ON public.inventory_items
    FOR EACH ROW EXECUTE FUNCTION public.live_signal_row('inventory', '', 'branch');
  CREATE OR REPLACE TRIGGER live_signal_update AFTER UPDATE ON public.inventory_items
    FOR EACH ROW WHEN (OLD.* IS DISTINCT FROM NEW.*) EXECUTE FUNCTION public.live_signal_row('inventory', '', 'branch');
END;
$$;

COMMIT;

-- Rollback (the Admin role hears inventory changes again):
--   re-run section 7 of 20261222200000_supervisor_account_inventory.sql (the three 'inventory' triggers with 'admin').
