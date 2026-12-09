-- Task types catalog ("Tasks and Evaluations" / المهام والتقييمات).
--
-- Requested by the user on 2026-12-09. User decisions:
--   * The Admin profile's "Performance evaluations" section becomes
--     "Tasks and Evaluations": it lists every task type with its rating, and
--     the Admin can add new task types that Workers can then choose.
--   * A new task type has a name entered by the Admin in all four languages
--     (ar, en, hi, ur; no automatic translation) and a rating from 1 to 5.
--     Photos are optional (minimum 0), a vehicle is optional, and there is no
--     handover inspection.
--   * Any type, built-in or new, can be hidden from Workers and shown again.
--     Hidden types keep their name on past tasks. Only a type the Admin added
--     and that no task uses yet can be deleted; built-in types never.
--
-- Contents:
--   1. worker_task_types: one row per task type (server-only). The seven
--      built-in types are seeded, with their current rating copied from
--      worker_task_ratings. Built-in names stay translated in the app (names
--      is NULL); a new type stores its four names.
--   2. worker_work_reports.task_type now references worker_task_types (the
--      fixed CHECK list is dropped); deleting a used type is refused by the
--      foreign key. New types do not need a vehicle.
--   3. A hidden type cannot be used to start a new task.
--   4. The approval rating snapshot reads the rating from worker_task_types.
--      worker_task_ratings is no longer used and is kept (rollback path).
--
-- Access model unchanged: server-only table (RLS forced, no policies,
-- service_role only); the app authorizes `evaluations:manage`.
--
-- Requires 20261209120000. Apply BEFORE deploying the app version that reads
-- worker_task_types. Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Catalog ──────────────────────────────────────────────────────────────
-- A new type's names: exactly ar, en, hi, ur; each trimmed, single-spaced, 2–60 characters.
CREATE OR REPLACE FUNCTION public.worker_task_type_names_valid(p_names jsonb)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT jsonb_typeof(p_names) = 'object'
    AND (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(p_names) AS k) = ARRAY['ar', 'en', 'hi', 'ur']
    AND (SELECT bool_and(
          jsonb_typeof(v) = 'string'
          AND (v #>> '{}') = btrim(v #>> '{}')
          AND (v #>> '{}') !~ '\s{2,}'
          AND char_length(v #>> '{}') BETWEEN 2 AND 60)
        FROM jsonb_each(p_names) AS e(k, v));
$$;
REVOKE ALL ON FUNCTION public.worker_task_type_names_valid(jsonb) FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS public.worker_task_types (
  key         text        PRIMARY KEY,
  builtin     boolean     NOT NULL DEFAULT false,
  names       jsonb,
  rating      smallint    CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
  hidden      boolean     NOT NULL DEFAULT false,
  created_by  uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  updated_by  uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT worker_task_types_key CHECK (
    builtin = (key IN ('standard_wash', 'deep_wash', 'vehicle_pickup', 'vehicle_delivery', 'vehicle_transfer', 'refueling', 'other'))
    AND (builtin OR key ~ '^custom_[0-9a-f]{32}$')
  ),
  -- Built-in names are translated in the app; a new type carries its own four names and a rating.
  CONSTRAINT worker_task_types_custom CHECK (
    CASE WHEN builtin THEN names IS NULL
         ELSE names IS NOT NULL AND public.worker_task_type_names_valid(names) AND rating IS NOT NULL END
  )
);
CREATE OR REPLACE TRIGGER worker_task_types_set_updated_at
  BEFORE UPDATE ON public.worker_task_types FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- The key, kind, and creation record never change; built-in types are never deleted.
CREATE OR REPLACE FUNCTION public.worker_task_types_guard()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.builtin THEN
      RAISE EXCEPTION 'built-in task types cannot be deleted' USING ERRCODE = 'check_violation';
    END IF;
    RETURN OLD;
  END IF;
  IF (NEW.key, NEW.builtin, NEW.created_by, NEW.created_at) IS DISTINCT FROM (OLD.key, OLD.builtin, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'task type identity is immutable' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER worker_task_types_guard
  BEFORE UPDATE OR DELETE ON public.worker_task_types
  FOR EACH ROW EXECUTE FUNCTION public.worker_task_types_guard();
REVOKE ALL ON FUNCTION public.worker_task_types_guard() FROM PUBLIC, anon, authenticated;

ALTER TABLE public.worker_task_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.worker_task_types FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.worker_task_types FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.worker_task_types TO service_role;
REVOKE TRUNCATE, TRIGGER, REFERENCES ON public.worker_task_types FROM service_role;

-- Built-in types, with the rating each currently has (if any). A re-run keeps existing rows.
INSERT INTO public.worker_task_types (key, builtin, rating, updated_by)
SELECT t.key, true, r.rating, r.updated_by
FROM unnest(ARRAY['standard_wash', 'deep_wash', 'vehicle_pickup', 'vehicle_delivery', 'vehicle_transfer', 'refueling', 'other']) AS t(key)
LEFT JOIN public.worker_task_ratings r ON r.task_type = t.key
ON CONFLICT (key) DO NOTHING;

-- ── 2. Tasks reference the catalog ──────────────────────────────────────────
ALTER TABLE public.worker_work_reports
  DROP CONSTRAINT IF EXISTS worker_work_reports_task_type_check,
  DROP CONSTRAINT IF EXISTS worker_work_reports_task_type_fkey,
  DROP CONSTRAINT IF EXISTS worker_work_reports_new_task;
ALTER TABLE public.worker_work_reports
  ADD CONSTRAINT worker_work_reports_task_type_fkey
    FOREIGN KEY (task_type) REFERENCES public.worker_task_types (key) ON UPDATE RESTRICT ON DELETE RESTRICT,
  -- New tasks: a type, a description or a voice recording, and a vehicle for
  -- the built-in vehicle types (not "other", not types added by the Admin).
  ADD CONSTRAINT worker_work_reports_new_task CHECK (
    started_at IS NULL OR (
      task_type IS NOT NULL
      AND (title IS NOT NULL OR voice_path IS NOT NULL)
      AND (vehicle_id IS NOT NULL OR task_type NOT IN ('standard_wash', 'deep_wash', 'vehicle_pickup', 'vehicle_delivery', 'vehicle_transfer', 'refueling'))
    )
  );
-- The foreign key's delete check looks tasks up by type.
CREATE INDEX IF NOT EXISTS worker_work_reports_task_type_idx ON public.worker_work_reports (task_type) WHERE task_type IS NOT NULL;

-- ── 3. Hidden types cannot start new tasks ──────────────────────────────────
-- A task already in progress when its type is hidden can still be finished.
CREATE OR REPLACE FUNCTION public.worker_work_reports_type_visible()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF NEW.task_type IS NOT NULL
     AND EXISTS (SELECT 1 FROM public.worker_task_types t WHERE t.key = NEW.task_type AND t.hidden) THEN
    RAISE EXCEPTION 'task type is hidden' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER worker_work_reports_type_visible
  BEFORE INSERT ON public.worker_work_reports
  FOR EACH ROW EXECUTE FUNCTION public.worker_work_reports_type_visible();
REVOKE ALL ON FUNCTION public.worker_work_reports_type_visible() FROM PUBLIC, anon, authenticated;

-- ── 4. Rating received on approval, from the catalog ────────────────────────
CREATE OR REPLACE FUNCTION public.worker_work_reports_rating_snapshot()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.status = 'pending' AND NEW.status = 'approved' THEN
    NEW.rating := (SELECT t.rating FROM public.worker_task_types t WHERE t.key = OLD.task_type);
  ELSE
    NEW.rating := OLD.rating;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_rating_snapshot() FROM PUBLIC, anon, authenticated;

COMMIT;

-- Rollback (types added by the Admin and tasks that use them must be removed
-- or remapped to 'other' first; ratings set after this migration are not
-- copied back to worker_task_ratings):
--   BEGIN;
--   CREATE OR REPLACE FUNCTION public.worker_work_reports_rating_snapshot() ... (version in 20261209120000);
--   DROP TRIGGER worker_work_reports_type_visible ON public.worker_work_reports;
--   DROP FUNCTION public.worker_work_reports_type_visible();
--   DROP INDEX public.worker_work_reports_task_type_idx;
--   ALTER TABLE public.worker_work_reports
--     DROP CONSTRAINT worker_work_reports_task_type_fkey,
--     DROP CONSTRAINT worker_work_reports_new_task;
--   ALTER TABLE public.worker_work_reports
--     ADD CONSTRAINT worker_work_reports_task_type_check CHECK (task_type IS NULL OR task_type IN ('standard_wash', 'deep_wash', 'vehicle_pickup', 'vehicle_delivery', 'vehicle_transfer', 'refueling', 'other')),
--     ADD CONSTRAINT worker_work_reports_new_task CHECK (started_at IS NULL OR (task_type IS NOT NULL AND (title IS NOT NULL OR voice_path IS NOT NULL) AND (task_type = 'other' OR vehicle_id IS NOT NULL)));
--   DROP TABLE public.worker_task_types;
--   DROP FUNCTION public.worker_task_types_guard();
--   DROP FUNCTION public.worker_task_type_names_valid(jsonb);
--   COMMIT;
