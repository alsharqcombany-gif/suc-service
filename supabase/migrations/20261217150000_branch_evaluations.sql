-- Branch evaluation (التقييم) on the Admin profile.
--
-- Requested by the user on 2026-12-17:
--   * The Admin configures how each branch (or all branches) is evaluated:
--     which criteria (monthly task volume, task ratings, time & quality,
--     worker comparison, custom rules such as "every 5 washes = 1 star"),
--     how each criterion contributes (a weight), and the period (monthly,
--     quarterly, or a fixed range). No fixed formula: the configuration is
--     stored per evaluation and applied by the app.
--   * Star values per task type and per difficulty level (easy, medium,
--     hard), set independently, fractions allowed. A finished task scores its
--     type's stars + its difficulty's stars.
--   * Changing those values applies to future scores only: the values are
--     copied onto the task when Follow-up approves it (same moment and rule
--     as the 1–5 rating, migration 20261209120000) and never change after.
--     Tasks approved before a value was set carry NULL for that part.
--
-- Contents:
--   1. worker_task_types.evaluation_stars (NULL = not set).
--   2. evaluation_difficulty_stars: one row per difficulty (no row = not set).
--   3. worker_work_reports.type_stars / difficulty_stars, copied at approval.
--   4. branch_evaluations: the Admin's evaluation configurations.
--   5. set_evaluation_stars(): saves every star value in one transaction.
--   6. evaluation_task_buckets(): finished tasks of a period, grouped by
--      worker, type, status, rating and on-time state (small result for any
--      number of tasks).
--
-- Access model unchanged: server-only (RLS forced, no policies, service_role
-- only); the app authorizes `evaluations:manage`.
--
-- Requires 20261212090000. Apply BEFORE deploying the app version that uses
-- it. Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Stars per task type ──────────────────────────────────────────────────
ALTER TABLE public.worker_task_types ADD COLUMN IF NOT EXISTS evaluation_stars numeric(5,2);
ALTER TABLE public.worker_task_types DROP CONSTRAINT IF EXISTS worker_task_types_evaluation_stars;
ALTER TABLE public.worker_task_types
  ADD CONSTRAINT worker_task_types_evaluation_stars CHECK (evaluation_stars IS NULL OR evaluation_stars BETWEEN 0 AND 100);

-- ── 2. Stars per difficulty ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.evaluation_difficulty_stars (
  difficulty  text         PRIMARY KEY CHECK (difficulty IN ('easy', 'medium', 'hard')),
  stars       numeric(5,2) NOT NULL CHECK (stars BETWEEN 0 AND 100),
  updated_by  uuid         NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at  timestamptz  NOT NULL DEFAULT now(),
  updated_at  timestamptz  NOT NULL DEFAULT now()
);
CREATE OR REPLACE TRIGGER evaluation_difficulty_stars_set_updated_at
  BEFORE UPDATE ON public.evaluation_difficulty_stars FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
ALTER TABLE public.evaluation_difficulty_stars ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.evaluation_difficulty_stars FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.evaluation_difficulty_stars FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.evaluation_difficulty_stars TO service_role;
REVOKE TRUNCATE, TRIGGER, REFERENCES ON public.evaluation_difficulty_stars FROM service_role;

-- ── 3. Stars received on approval ───────────────────────────────────────────
ALTER TABLE public.worker_work_reports
  ADD COLUMN IF NOT EXISTS type_stars numeric(5,2),
  ADD COLUMN IF NOT EXISTS difficulty_stars numeric(5,2);
ALTER TABLE public.worker_work_reports DROP CONSTRAINT IF EXISTS worker_work_reports_stars;
ALTER TABLE public.worker_work_reports
  ADD CONSTRAINT worker_work_reports_stars CHECK (
    (type_stars IS NULL OR (type_stars BETWEEN 0 AND 100 AND status = 'approved'))
    AND (difficulty_stars IS NULL OR (difficulty_stars BETWEEN 0 AND 100 AND status = 'approved')));

-- Same as 20261209140000 plus the two star values. Never supplied by the app.
CREATE OR REPLACE FUNCTION public.worker_work_reports_rating_snapshot()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.status = 'pending' AND NEW.status = 'approved' THEN
    SELECT t.rating, t.evaluation_stars INTO NEW.rating, NEW.type_stars
      FROM public.worker_task_types t WHERE t.key = OLD.task_type;
    IF NOT FOUND THEN
      NEW.rating := NULL;
      NEW.type_stars := NULL;
    END IF;
    NEW.difficulty_stars := (SELECT d.stars FROM public.evaluation_difficulty_stars d WHERE d.difficulty = OLD.difficulty);
  ELSE
    NEW.rating := OLD.rating;
    NEW.type_stars := OLD.type_stars;
    NEW.difficulty_stars := OLD.difficulty_stars;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_rating_snapshot() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.worker_work_reports_rating_insert()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.rating := NULL;
  NEW.type_stars := NULL;
  NEW.difficulty_stars := NULL;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.worker_work_reports_rating_insert() FROM PUBLIC, anon, authenticated;

-- ── 4. Evaluation configurations ────────────────────────────────────────────
-- criteria: validated by the app (features/excellence/evaluation.ts); the
-- table only bounds its shape and size. An evaluation limited to a branch is
-- removed with that branch (it cannot apply to anything else).
CREATE TABLE IF NOT EXISTS public.branch_evaluations (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text        NOT NULL CHECK (char_length(name) BETWEEN 2 AND 80 AND name = btrim(name)),
  branch_id     uuid        REFERENCES public.branches (id) ON DELETE CASCADE,
  period        text        NOT NULL CHECK (period IN ('month', 'quarter', 'custom')),
  period_start  date,
  period_end    date,
  aggregate     text        NOT NULL CHECK (aggregate IN ('total', 'per_worker')),
  criteria      jsonb       NOT NULL CHECK (jsonb_typeof(criteria) = 'object' AND pg_column_size(criteria) <= 16384),
  active        boolean     NOT NULL DEFAULT true,
  created_by    uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  updated_by    uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT branch_evaluations_custom_period CHECK (
    CASE WHEN period = 'custom'
      THEN period_start IS NOT NULL AND period_end IS NOT NULL AND period_start <= period_end AND period_end - period_start <= 366
      ELSE period_start IS NULL AND period_end IS NULL END)
);
CREATE OR REPLACE TRIGGER branch_evaluations_set_updated_at
  BEFORE UPDATE ON public.branch_evaluations FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();
CREATE INDEX IF NOT EXISTS branch_evaluations_branch_id_idx ON public.branch_evaluations (branch_id) WHERE branch_id IS NOT NULL;
ALTER TABLE public.branch_evaluations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.branch_evaluations FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.branch_evaluations FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.branch_evaluations TO service_role;
REVOKE TRUNCATE, TRIGGER, REFERENCES ON public.branch_evaluations FROM service_role;

-- ── 5. Save every star value at once ────────────────────────────────────────
-- p_types: {"<task type key>": number | null}; p_difficulties: {"easy" | "medium" | "hard": number | null}.
-- Unknown type keys are refused; null clears a value. All or nothing.
CREATE OR REPLACE FUNCTION public.set_evaluation_stars(p_types jsonb, p_difficulties jsonb, p_admin uuid)
RETURNS void
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_key text;
  v_value jsonb;
  v_count integer;
BEGIN
  IF jsonb_typeof(p_types) <> 'object' OR jsonb_typeof(p_difficulties) <> 'object' THEN
    RAISE EXCEPTION 'invalid star values' USING ERRCODE = 'check_violation';
  END IF;
  FOR v_key, v_value IN SELECT * FROM jsonb_each(p_types) LOOP
    IF jsonb_typeof(v_value) NOT IN ('number', 'null') THEN
      RAISE EXCEPTION 'invalid star value' USING ERRCODE = 'check_violation';
    END IF;
    UPDATE public.worker_task_types
      SET evaluation_stars = CASE WHEN jsonb_typeof(v_value) = 'null' THEN NULL ELSE (v_value #>> '{}')::numeric END,
          updated_by = p_admin
      WHERE key = v_key
        AND evaluation_stars IS DISTINCT FROM CASE WHEN jsonb_typeof(v_value) = 'null' THEN NULL ELSE (v_value #>> '{}')::numeric END;
    IF NOT FOUND THEN
      SELECT count(*) INTO v_count FROM public.worker_task_types WHERE key = v_key;
      IF v_count = 0 THEN
        RAISE EXCEPTION 'unknown task type' USING ERRCODE = 'foreign_key_violation';
      END IF;
    END IF;
  END LOOP;
  FOR v_key, v_value IN SELECT * FROM jsonb_each(p_difficulties) LOOP
    IF v_key NOT IN ('easy', 'medium', 'hard') OR jsonb_typeof(v_value) NOT IN ('number', 'null') THEN
      RAISE EXCEPTION 'invalid difficulty star value' USING ERRCODE = 'check_violation';
    END IF;
    IF jsonb_typeof(v_value) = 'null' THEN
      DELETE FROM public.evaluation_difficulty_stars WHERE difficulty = v_key;
    ELSE
      INSERT INTO public.evaluation_difficulty_stars (difficulty, stars, updated_by)
        VALUES (v_key, (v_value #>> '{}')::numeric, p_admin)
        ON CONFLICT (difficulty) DO UPDATE SET stars = EXCLUDED.stars, updated_by = EXCLUDED.updated_by
        WHERE public.evaluation_difficulty_stars.stars IS DISTINCT FROM EXCLUDED.stars;
    END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.set_evaluation_stars(jsonb, jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.set_evaluation_stars(jsonb, jsonb, uuid) TO service_role;

-- ── 6. Finished tasks of a period, grouped ──────────────────────────────────
-- Finished = pending, approved or rejected, by completed_at in [p_from, p_to).
-- on_time: NULL without an allotted time (or duration), else duration <= allotted
-- (same rule as finishedOnTime in features/work/model.ts).
-- stars: sum of type_stars + difficulty_stars over the group's tasks that have
-- at least one of them; starred: how many such tasks.
CREATE OR REPLACE FUNCTION public.evaluation_task_buckets(p_from timestamptz, p_to timestamptz)
RETURNS TABLE (worker_id uuid, task_type text, status text, rating smallint, on_time boolean, tasks integer, stars numeric, starred integer)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT r.worker_id, r.task_type, r.status, r.rating,
         CASE WHEN r.allotted_minutes IS NULL OR r.duration_minutes IS NULL THEN NULL ELSE r.duration_minutes <= r.allotted_minutes END AS on_time,
         count(*)::integer AS tasks,
         coalesce(sum(coalesce(r.type_stars, 0) + coalesce(r.difficulty_stars, 0)) FILTER (WHERE r.type_stars IS NOT NULL OR r.difficulty_stars IS NOT NULL), 0) AS stars,
         (count(*) FILTER (WHERE r.type_stars IS NOT NULL OR r.difficulty_stars IS NOT NULL))::integer AS starred
  FROM public.worker_work_reports r
  WHERE r.status IN ('pending', 'approved', 'rejected')
    AND r.completed_at >= p_from AND r.completed_at < p_to
  GROUP BY 1, 2, 3, 4, 5
  ORDER BY 1, 2, 3, 4, 5;
$$;
REVOKE ALL ON FUNCTION public.evaluation_task_buckets(timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.evaluation_task_buckets(timestamptz, timestamptz) TO service_role;

-- Finished tasks of every worker in a period (the per-worker index starts with worker_id).
CREATE INDEX IF NOT EXISTS worker_work_reports_completed_idx
  ON public.worker_work_reports (completed_at) WHERE completed_at IS NOT NULL;

COMMIT;

-- Rollback:
--   BEGIN;
--   DROP INDEX IF EXISTS public.worker_work_reports_completed_idx;
--   DROP FUNCTION IF EXISTS public.evaluation_task_buckets(timestamptz, timestamptz);
--   DROP FUNCTION IF EXISTS public.set_evaluation_stars(jsonb, jsonb, uuid);
--   DROP TABLE IF EXISTS public.branch_evaluations;
--   restore worker_work_reports_rating_snapshot() from 20261209140000 and
--     worker_work_reports_rating_insert() from 20261209120000;
--   ALTER TABLE public.worker_work_reports DROP CONSTRAINT IF EXISTS worker_work_reports_stars,
--     DROP COLUMN IF EXISTS type_stars, DROP COLUMN IF EXISTS difficulty_stars;
--   DROP TABLE IF EXISTS public.evaluation_difficulty_stars;
--   ALTER TABLE public.worker_task_types DROP CONSTRAINT IF EXISTS worker_task_types_evaluation_stars,
--     DROP COLUMN IF EXISTS evaluation_stars;
--   COMMIT;
