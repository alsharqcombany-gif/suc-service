-- Fault categories catalog ("Fault categories" / تصنيفات الأعطال).
--
-- Requested by the user on 2026-12-13. User decisions:
--   * The fault categories of a maintenance card (periodic, damage, accident)
--     are configured by the Admin from a card on the Admin profile page. The
--     Admin can add new categories (a name in each of the four languages, no
--     automatic translation), like the task types (20261209140000).
--   * Each category has a range of days (minimum to maximum) and a default
--     inside it. The days set a new card's expected completion date (due_at):
--     the day the card is opened plus the days, at 23:59 Asia/Riyadh.
--   * Per category, the Admin chooses whether the Maintenance Supervisor may
--     pick the number of days (within the range) when creating a card. When
--     not, the card gets the default. The free date picker is no longer
--     offered when creating a card.
--   * As with task types: any category can be hidden from new cards and shown
--     again; only a category the Admin added and that no card uses can be
--     deleted; built-in categories never.
--
-- Contents:
--   1. maintenance_fault_types: one row per category (server-only). The three
--      built-in categories are seeded with 1–30 days, default 7, and the
--      supervisor may choose: the closest to today's free date picker until
--      the Admin sets real values. Built-in names stay translated in the app
--      (names is NULL); an added category stores its four names, validated by
--      the task types' name check (same rules).
--   2. maintenance_cards.fault_type references the catalog (the fixed list in
--      maintenance_cards_workflow_check is dropped; the rest of that check is
--      unchanged); deleting a used category is refused by the foreign key.
--   3. A hidden category cannot be used by a new card, or newly chosen when a
--      card is edited (a card keeps a category hidden after it was chosen).
--
-- The due date itself is computed and checked against the range by the app
-- server (`createMaintenanceCard`), which reads the category from this table;
-- browsers only send the number of days. The existing due-date guard
-- (20261213100000: set once, then only by an approved extension) still applies.
--
-- Access model: server-only table (RLS forced, no policies, service_role
-- only); the app authorizes `fault-types:manage` (Admin) for changes.
--
-- Requires 20261209140000 (worker_task_type_names_valid) and 20261206310000.
-- Apply BEFORE deploying the app version that reads maintenance_fault_types.
-- Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Catalog ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.maintenance_fault_types (
  key                 text        PRIMARY KEY,
  builtin             boolean     NOT NULL DEFAULT false,
  names               jsonb,
  min_days            smallint    NOT NULL,
  max_days            smallint    NOT NULL,
  default_days        smallint    NOT NULL,
  supervisor_chooses  boolean     NOT NULL DEFAULT false,
  hidden              boolean     NOT NULL DEFAULT false,
  created_by          uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  updated_by          uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT maintenance_fault_types_key CHECK (
    builtin = (key IN ('periodic', 'damage', 'accident'))
    AND (builtin OR key ~ '^custom_[0-9a-f]{32}$')
  ),
  -- Built-in names are translated in the app; an added category carries its own four names.
  CONSTRAINT maintenance_fault_types_names CHECK (
    CASE WHEN builtin THEN names IS NULL
         ELSE names IS NOT NULL AND public.worker_task_type_names_valid(names) END
  ),
  -- 1 to 365 days (the extension limit), minimum ≤ default ≤ maximum.
  CONSTRAINT maintenance_fault_types_days CHECK (
    min_days BETWEEN 1 AND 365
    AND max_days BETWEEN min_days AND 365
    AND default_days BETWEEN min_days AND max_days
  )
);
CREATE OR REPLACE TRIGGER maintenance_fault_types_set_updated_at
  BEFORE UPDATE ON public.maintenance_fault_types FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- The key, kind, and creation record never change; built-in categories are never deleted.
CREATE OR REPLACE FUNCTION public.maintenance_fault_types_guard()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.builtin THEN
      RAISE EXCEPTION 'built-in fault categories cannot be deleted' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF (NEW.key, NEW.builtin, NEW.created_by, NEW.created_at) IS DISTINCT FROM (OLD.key, OLD.builtin, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'fault category identity is immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER maintenance_fault_types_guard
  BEFORE UPDATE OR DELETE ON public.maintenance_fault_types
  FOR EACH ROW EXECUTE FUNCTION public.maintenance_fault_types_guard();
REVOKE ALL ON FUNCTION public.maintenance_fault_types_guard() FROM PUBLIC, anon, authenticated;

ALTER TABLE public.maintenance_fault_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.maintenance_fault_types FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.maintenance_fault_types FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.maintenance_fault_types TO service_role;
REVOKE TRUNCATE, TRIGGER, REFERENCES ON public.maintenance_fault_types FROM service_role;

-- Built-in categories. A re-run keeps existing rows (and the Admin's values).
INSERT INTO public.maintenance_fault_types (key, builtin, min_days, max_days, default_days, supervisor_chooses)
SELECT k, true, 1, 30, 7, true
FROM unnest(ARRAY['periodic', 'damage', 'accident']) AS k
ON CONFLICT (key) DO NOTHING;

-- ── 2. Cards reference the catalog ──────────────────────────────────────────
-- Same check as 20261206310000 without the fixed fault_type list.
ALTER TABLE public.maintenance_cards DROP CONSTRAINT IF EXISTS maintenance_cards_workflow_check;
ALTER TABLE public.maintenance_cards ADD CONSTRAINT maintenance_cards_workflow_check CHECK (
  priority IN ('medium', 'high', 'urgent')
  AND stage IN ('detected', 'to_workshop', 'in_progress', 'inspection', 'cleaning', 'returning', 'closed', 'on_hold')
  AND (stage = 'closed') = (status = 'closed')
  -- A held card records why and where it resumes; other stages carry no hold data.
  AND (stage = 'on_hold') = (hold_reason IS NOT NULL)
  AND (stage = 'on_hold') = (hold_resume_stage IS NOT NULL)
  AND (hold_reason IS NULL OR hold_reason IN ('financial_approval', 'parts', 'admin_approval', 'resources', 'other'))
  AND (hold_reason IS DISTINCT FROM 'other' OR char_length(btrim(coalesce(hold_note, ''))) >= 2)
  AND (hold_note IS NULL OR char_length(hold_note) <= 300)
  AND (hold_resume_stage IS NULL OR hold_resume_stage IN ('detected', 'to_workshop', 'in_progress', 'inspection', 'cleaning', 'returning'))
  AND (transport_by IS NULL OR transport_by IN ('supervisor', 'driver', 'workshop'))
  AND (expected_duration_hours IS NULL OR expected_duration_hours BETWEEN 0.5 AND 10000)
  AND (follow_up_after_hours IS NULL OR follow_up_after_hours BETWEEN 1 AND 720)
  AND cardinality(technicians) <= 30
  AND array_position(technicians, NULL) IS NULL
  AND (notes IS NULL OR char_length(notes) <= 2000)
  AND (actual_cost_sar IS NULL OR actual_cost_sar >= 0)
  AND (inspection_result IS NULL OR char_length(inspection_result) BETWEEN 2 AND 2000)
  AND (inspection_notes IS NULL OR char_length(inspection_notes) <= 2000)
  AND ((inspection_at IS NULL) = (inspection_by IS NULL))
  AND ((inspection_at IS NULL) = (inspection_result IS NULL))
);

ALTER TABLE public.maintenance_cards DROP CONSTRAINT IF EXISTS maintenance_cards_fault_type_fkey;
ALTER TABLE public.maintenance_cards
  ADD CONSTRAINT maintenance_cards_fault_type_fkey
    FOREIGN KEY (fault_type) REFERENCES public.maintenance_fault_types (key) ON UPDATE RESTRICT ON DELETE RESTRICT;
-- The foreign key's delete check looks cards up by category.
CREATE INDEX IF NOT EXISTS maintenance_cards_fault_type_idx ON public.maintenance_cards (fault_type);

-- ── 3. Hidden categories cannot be newly chosen ─────────────────────────────
CREATE OR REPLACE FUNCTION public.maintenance_cards_fault_type_visible()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF (TG_OP = 'INSERT' OR NEW.fault_type IS DISTINCT FROM OLD.fault_type)
     AND EXISTS (SELECT 1 FROM public.maintenance_fault_types t WHERE t.key = NEW.fault_type AND t.hidden) THEN
    RAISE EXCEPTION 'fault category is hidden' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER maintenance_cards_fault_type_visible
  BEFORE INSERT OR UPDATE OF fault_type ON public.maintenance_cards
  FOR EACH ROW EXECUTE FUNCTION public.maintenance_cards_fault_type_visible();
REVOKE ALL ON FUNCTION public.maintenance_cards_fault_type_visible() FROM PUBLIC, anon, authenticated;

COMMIT;

-- Rollback (cards that use categories the Admin added must be remapped to a
-- built-in category first, e.g. UPDATE ... SET fault_type = 'damage'):
--   BEGIN;
--   DROP TRIGGER maintenance_cards_fault_type_visible ON public.maintenance_cards;
--   DROP FUNCTION public.maintenance_cards_fault_type_visible();
--   DROP INDEX public.maintenance_cards_fault_type_idx;
--   ALTER TABLE public.maintenance_cards DROP CONSTRAINT maintenance_cards_fault_type_fkey;
--   ALTER TABLE public.maintenance_cards DROP CONSTRAINT maintenance_cards_workflow_check;
--   ALTER TABLE public.maintenance_cards ADD CONSTRAINT maintenance_cards_workflow_check CHECK (... version in 20261206310000 ...);
--   DROP TABLE public.maintenance_fault_types;
--   DROP FUNCTION public.maintenance_fault_types_guard();
--   COMMIT;
