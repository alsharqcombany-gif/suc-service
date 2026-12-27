-- Vehicle readings a task type asks for (user requests 2026-12-27): odometer, fuel, oil, and any other the Admin adds
-- by name (a number or a level), each asked before the work, after it, on both sides, or (the default) not at all.
-- The Admin sets them per type, built-in types included.
--
-- Contents:
--   1. worker_task_types.readings: {"odometer":"before"|"after"|"both", "fuel":…, "oil":…,
--      "custom":[{"id","name","kind":"number"|"level","timing"}]}; a missing key = not asked.
--   2. worker_work_reports.required_readings: copied from the type when the task starts (like the photo minimums) and
--      never changed, so editing a type never changes what a running task needs. NULL on older tasks.
--      worker_work_reports.readings: {"before":{…},"after":{…}} with odometer (whole km), fuel and oil (a level),
--      and the added ones by id.
--   4. reading_names on both tables: the added names, for the automatic translation (requires 20261227120000).
--   3. A trigger of its own (worker_work_reports_guard_update is unchanged): "before" is stored with the start and
--      "after" with the finish, each complete; nothing changes them afterwards; the odometer never goes down.
--
-- EFFECT ON EXISTING DATA: none; every type starts without readings. Works with the app version before this one.
-- Apply BEFORE deploying the app version that reads these columns. Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Per type ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.worker_task_readings_rule_valid(p jsonb)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN jsonb_typeof(p) IS DISTINCT FROM 'object' THEN false
    WHEN p ? 'custom' AND jsonb_typeof(p -> 'custom') <> 'array' THEN false
    ELSE NOT EXISTS (
      SELECT 1 FROM jsonb_each(p - 'custom') e
      WHERE e.key NOT IN ('odometer', 'fuel', 'oil') OR e.value NOT IN ('"before"'::jsonb, '"after"'::jsonb, '"both"'::jsonb)
    ) AND (
      -- Readings the Admin added: an id, a name, a number or a level, and when.
      SELECT count(*) <= 10 AND count(DISTINCT c ->> 'id') = count(*) AND coalesce(bool_and(coalesce(
        c ->> 'id' ~ '^custom_[0-9a-f]{8}$' AND char_length(c ->> 'name') BETWEEN 2 AND 60 AND c ->> 'name' = btrim(c ->> 'name')
        AND c ->> 'kind' IN ('number', 'level') AND c ->> 'timing' IN ('before', 'after', 'both'), false)), true)
      FROM jsonb_array_elements(coalesce(p -> 'custom', '[]'::jsonb)) c
    ) END;
$$;

-- One side's values: only known readings, each of its own kind (an added one is a number or a level).
CREATE OR REPLACE FUNCTION public.worker_task_readings_side_valid(p jsonb)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN jsonb_typeof(p) IS DISTINCT FROM 'object' THEN false ELSE NOT EXISTS (
    SELECT 1 FROM jsonb_each(p) e
    WHERE NOT CASE
      WHEN jsonb_typeof(e.value) = 'number' THEN
        CASE WHEN e.key = 'odometer' THEN (e.value #>> '{}')::numeric BETWEEN 0 AND 2000000 AND (e.value #>> '{}')::numeric % 1 = 0
          ELSE e.key ~ '^custom_[0-9a-f]{8}$' AND (e.value #>> '{}')::numeric BETWEEN 0 AND 1000000000 END
      ELSE (e.key IN ('fuel', 'oil') OR e.key ~ '^custom_[0-9a-f]{8}$')
        AND e.value IN ('"empty"'::jsonb, '"quarter"'::jsonb, '"half"'::jsonb, '"three_quarters"'::jsonb, '"full"'::jsonb) END
  ) END;
$$;

-- Whether a reading asked on this side is missing, or is a number where a level is asked (or the reverse).
CREATE OR REPLACE FUNCTION public.worker_task_readings_missing(p_rule jsonb, p_side text, p_values jsonb)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM (
      SELECT e.key, e.value AS timing, CASE e.key WHEN 'odometer' THEN 'number' ELSE 'level' END AS kind FROM jsonb_each_text(coalesce(p_rule, '{}'::jsonb) - 'custom') e
      UNION ALL
      SELECT c ->> 'id', c ->> 'timing', c ->> 'kind' FROM jsonb_array_elements(coalesce(p_rule -> 'custom', '[]'::jsonb)) c
    ) r
    WHERE r.timing IN (p_side, 'both')
      AND jsonb_typeof(p_values -> r.key) IS DISTINCT FROM CASE r.kind WHEN 'level' THEN 'string' ELSE 'number' END
  );
$$;

CREATE OR REPLACE FUNCTION public.worker_task_readings_valid(p jsonb)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT CASE WHEN jsonb_typeof(p) IS DISTINCT FROM 'object' THEN false ELSE NOT EXISTS (
    SELECT 1 FROM jsonb_each(p) e
    WHERE e.key NOT IN ('before', 'after') OR NOT public.worker_task_readings_side_valid(e.value)
  ) END;
$$;

-- Constraints and triggers run these as the writing role (see 20261209150000).
REVOKE ALL ON FUNCTION public.worker_task_readings_rule_valid(jsonb), public.worker_task_readings_side_valid(jsonb), public.worker_task_readings_valid(jsonb), public.worker_task_readings_missing(jsonb, text, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.worker_task_readings_rule_valid(jsonb), public.worker_task_readings_side_valid(jsonb), public.worker_task_readings_valid(jsonb), public.worker_task_readings_missing(jsonb, text, jsonb) TO service_role;

ALTER TABLE public.worker_task_types ADD COLUMN IF NOT EXISTS readings jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.worker_task_types DROP CONSTRAINT IF EXISTS worker_task_types_readings;
ALTER TABLE public.worker_task_types ADD CONSTRAINT worker_task_types_readings CHECK (public.worker_task_readings_rule_valid(readings));

-- ── 2. Per task ─────────────────────────────────────────────────────────────
ALTER TABLE public.worker_work_reports
  ADD COLUMN IF NOT EXISTS required_readings jsonb,
  ADD COLUMN IF NOT EXISTS readings jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.worker_work_reports DROP CONSTRAINT IF EXISTS worker_work_reports_readings;
ALTER TABLE public.worker_work_reports ADD CONSTRAINT worker_work_reports_readings CHECK (public.worker_task_readings_valid(readings));

-- ── 3. When they are given ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.worker_work_reports_readings_guard()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_side text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT t.readings INTO NEW.required_readings FROM public.worker_task_types t WHERE t.key = NEW.task_type;
    IF NEW.readings ? 'after' THEN
      RAISE EXCEPTION 'suc:readings_after_at_start' USING ERRCODE = '23514';
    END IF;
    v_side := 'before';
  ELSE
    NEW.required_readings := OLD.required_readings;
    IF OLD.status = 'in_progress' AND NEW.status IN ('pending', 'recorded') THEN
      IF NEW.readings -> 'before' IS DISTINCT FROM OLD.readings -> 'before' THEN
        RAISE EXCEPTION 'suc:readings_final' USING ERRCODE = '23514';
      END IF;
      IF (NEW.readings #>> '{after,odometer}')::numeric < (NEW.readings #>> '{before,odometer}')::numeric THEN
        RAISE EXCEPTION 'suc:odometer_lower' USING ERRCODE = '23514';
      END IF;
      v_side := 'after';
    ELSIF NEW.readings IS DISTINCT FROM OLD.readings THEN
      RAISE EXCEPTION 'suc:readings_final' USING ERRCODE = '23514';
    ELSE
      RETURN NEW;
    END IF;
  END IF;

  IF public.worker_task_readings_missing(NEW.required_readings, v_side, NEW.readings -> v_side) THEN
    RAISE EXCEPTION 'suc:readings_required' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_readings_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS worker_work_reports_readings_guard ON public.worker_work_reports;
CREATE TRIGGER worker_work_reports_readings_guard
  BEFORE INSERT OR UPDATE ON public.worker_work_reports
  FOR EACH ROW EXECUTE FUNCTION public.worker_work_reports_readings_guard();

-- ── 4. Names of the added readings, translated like every name people type ───
ALTER TABLE public.worker_task_types ADD COLUMN IF NOT EXISTS reading_names jsonb GENERATED ALWAYS AS (jsonb_path_query_array(readings, '$.custom[*].name')) STORED;
ALTER TABLE public.worker_work_reports ADD COLUMN IF NOT EXISTS reading_names jsonb GENERATED ALWAYS AS (jsonb_path_query_array(required_readings, '$.custom[*].name')) STORED;
SELECT public.translation_register(t, c) FROM (VALUES
  ('worker_task_types', ARRAY['reading_names']),
  ('worker_work_reports', ARRAY['reading_names'])
) AS s(t, c);

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261227190000', 'task_type_readings') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (deletes the readings recorded so far):
--   BEGIN;
--   DELETE FROM public.translation_sources WHERE column_name = 'reading_names';
--   SELECT public.translation_register('worker_task_types', ARRAY['names']), public.translation_register('worker_work_reports', ARRAY['title']);
--   ALTER TABLE public.worker_work_reports DROP COLUMN IF EXISTS reading_names;
--   ALTER TABLE public.worker_task_types DROP COLUMN IF EXISTS reading_names;
--   DROP TRIGGER IF EXISTS worker_work_reports_readings_guard ON public.worker_work_reports;
--   DROP FUNCTION IF EXISTS public.worker_work_reports_readings_guard();
--   ALTER TABLE public.worker_work_reports DROP CONSTRAINT IF EXISTS worker_work_reports_readings, DROP COLUMN IF EXISTS readings, DROP COLUMN IF EXISTS required_readings;
--   ALTER TABLE public.worker_task_types DROP CONSTRAINT IF EXISTS worker_task_types_readings, DROP COLUMN IF EXISTS readings;
--   DROP FUNCTION IF EXISTS public.worker_task_readings_missing(jsonb, text, jsonb), public.worker_task_readings_valid(jsonb), public.worker_task_readings_side_valid(jsonb), public.worker_task_readings_rule_valid(jsonb);
--   DELETE FROM supabase_migrations.schema_migrations WHERE version = '20261227190000';
--   NOTIFY pgrst, 'reload schema';
--   COMMIT;
