-- Excellence & evaluation dashboard (لوحة التميز والتقييم) and task ratings.
--
-- Requested by the user on 2026-12-09. User decisions:
--   * The Admin defines, in "Performance evaluations" on the Admin profile
--     page, a rating from 1 to 5 for each task type ("evaluation cards").
--   * A Worker chooses the task type when starting a task; when Follow-up
--     approves the finished task, the Worker receives that type's rating.
--     The value is copied onto the task at approval time, so later changes to
--     a card never rewrite past ratings. Tasks approved before a card existed,
--     rejected tasks, and older reports without a type have no rating
--     (never an artificial zero).
--   * Daily ranking: who did the most work today in the branch. Monthly top 3:
--     who did the most work approved by Follow-up this month (Asia/Riyadh).
--   * Workers see only workers of their own branch. The branch is held by the
--     server in app_metadata.branch_id (users cannot write app_metadata);
--     only Admin may change their own branch afterwards (the app enforces it).
--
-- Contents:
--   1. worker_task_ratings: one 1–5 rating per task type (server-only).
--   2. worker_work_reports.rating: copied by trigger on pending → approved.
--   3. app_metadata.branch_id backfilled from completed profiles.
--   4. Realtime: a private broadcast "excellence:<branch id>" signals that the
--      branch's rankings changed (no data in the message); only Workers whose
--      JWT app_metadata.branch_id matches may receive it. The page then
--      reloads its data through the server, scoped to the caller's branch.
--
-- Access model unchanged: server-only tables (RLS forced, no policies,
-- service_role only); the app authorizes `evaluations:manage`,
-- `work:review`, and `excellence:view`.
--
-- Requires 20261209100000 (task types). Apply BEFORE deploying the app
-- version that uses these columns. Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Ratings per task type ────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.worker_task_ratings (
  task_type   text        PRIMARY KEY CHECK (task_type IN ('standard_wash', 'deep_wash', 'vehicle_pickup', 'vehicle_delivery', 'vehicle_transfer', 'refueling', 'other')),
  rating      smallint    NOT NULL CHECK (rating BETWEEN 1 AND 5),
  updated_by  uuid        NOT NULL REFERENCES auth.users (id) ON DELETE RESTRICT,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE TRIGGER worker_task_ratings_set_updated_at
  BEFORE UPDATE ON public.worker_task_ratings FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

ALTER TABLE public.worker_task_ratings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.worker_task_ratings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.worker_task_ratings FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.worker_task_ratings TO service_role;
REVOKE TRUNCATE, TRIGGER, REFERENCES ON public.worker_task_ratings FROM service_role;

-- ── 2. Rating received on approval ──────────────────────────────────────────
ALTER TABLE public.worker_work_reports ADD COLUMN IF NOT EXISTS rating smallint;
ALTER TABLE public.worker_work_reports DROP CONSTRAINT IF EXISTS worker_work_reports_rating;
ALTER TABLE public.worker_work_reports
  ADD CONSTRAINT worker_work_reports_rating CHECK (rating IS NULL OR (rating BETWEEN 1 AND 5 AND status = 'approved'));

-- Runs after worker_work_reports_guard_update (triggers fire in name order).
-- The rating is never supplied by the app: it is the task type's rating at
-- the moment of approval, and it never changes afterwards.
CREATE OR REPLACE FUNCTION public.worker_work_reports_rating_snapshot()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  IF OLD.status = 'pending' AND NEW.status = 'approved' THEN
    NEW.rating := (SELECT r.rating FROM public.worker_task_ratings r WHERE r.task_type = OLD.task_type);
  ELSE
    NEW.rating := OLD.rating;
  END IF;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER worker_work_reports_rating_snapshot
  BEFORE UPDATE ON public.worker_work_reports
  FOR EACH ROW EXECUTE FUNCTION public.worker_work_reports_rating_snapshot();
REVOKE ALL ON FUNCTION public.worker_work_reports_rating_snapshot() FROM PUBLIC, anon, authenticated;

-- New rows never carry a rating.
CREATE OR REPLACE FUNCTION public.worker_work_reports_rating_insert()
RETURNS trigger
LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
  NEW.rating := NULL;
  RETURN NEW;
END;
$$;
CREATE OR REPLACE TRIGGER worker_work_reports_rating_insert
  BEFORE INSERT ON public.worker_work_reports
  FOR EACH ROW EXECUTE FUNCTION public.worker_work_reports_rating_insert();
REVOKE ALL ON FUNCTION public.worker_work_reports_rating_insert() FROM PUBLIC, anon, authenticated;

-- Branch rankings read finished tasks of a set of workers within a day or month.
CREATE INDEX IF NOT EXISTS worker_work_reports_worker_completed_idx
  ON public.worker_work_reports (worker_id, completed_at) WHERE completed_at IS NOT NULL;

-- ── 3. Server-held branch (app_metadata.branch_id) ──────────────────────────
-- Copies the branch of every completed profile that has none yet: the stored
-- branch id when it names a branch, else a branch with the same name (older
-- profiles stored only the name). Profiles matching no branch are left alone;
-- their owners choose a branch on the profile page, once.
UPDATE auth.users u
SET raw_app_meta_data = coalesce(u.raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('branch_id', m.branch_id)
FROM (
  SELECT u2.id, coalesce(
    (SELECT b.id::text FROM public.branches b WHERE b.id::text = u2.raw_user_meta_data -> 'profile' ->> 'branchId'),
    (SELECT b.id::text FROM public.branches b WHERE lower(b.name) = lower(btrim(u2.raw_user_meta_data -> 'profile' ->> 'branch')))
  ) AS branch_id
  FROM auth.users u2
  WHERE nullif(u2.raw_app_meta_data ->> 'branch_id', '') IS NULL
    AND jsonb_typeof(u2.raw_user_meta_data -> 'profile') = 'object'
) m
WHERE u.id = m.id AND m.branch_id IS NOT NULL;

-- ── 4. Realtime change signal per branch ────────────────────────────────────
-- Sends an empty "changed" broadcast to the task owner's branch after any
-- insert or update. A failure to signal never blocks the task write.
CREATE OR REPLACE FUNCTION public.worker_work_reports_signal_branch()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_branch text;
BEGIN
  SELECT nullif(u.raw_app_meta_data ->> 'branch_id', '') INTO v_branch FROM auth.users u WHERE u.id = NEW.worker_id;
  IF v_branch IS NOT NULL THEN
    BEGIN
      PERFORM realtime.send('{}'::jsonb, 'changed', 'excellence:' || v_branch, true);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'excellence signal failed: %', SQLSTATE;
    END;
  END IF;
  RETURN NULL;
END;
$$;
CREATE OR REPLACE TRIGGER worker_work_reports_signal_branch
  AFTER INSERT OR UPDATE ON public.worker_work_reports
  FOR EACH ROW EXECUTE FUNCTION public.worker_work_reports_signal_branch();
REVOKE ALL ON FUNCTION public.worker_work_reports_signal_branch() FROM PUBLIC, anon, authenticated;

-- Only a Worker whose server-held branch is <branch id> may join "excellence:<branch id>".
CREATE OR REPLACE FUNCTION public.excellence_can_receive(p_topic text)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL
    AND (SELECT public.request_app_role()) = 'worker'
    AND nullif(auth.jwt() -> 'app_metadata' ->> 'branch_id', '') IS NOT NULL
    AND p_topic = 'excellence:' || (auth.jwt() -> 'app_metadata' ->> 'branch_id');
$$;
REVOKE ALL ON FUNCTION public.excellence_can_receive(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.excellence_can_receive(text) TO authenticated;

-- Receive only; there is no INSERT policy for these topics, so clients cannot send on them.
DROP POLICY IF EXISTS excellence_receive ON realtime.messages;
CREATE POLICY excellence_receive ON realtime.messages
  FOR SELECT TO authenticated
  USING (
    realtime.messages.extension = 'broadcast'
    AND (SELECT public.excellence_can_receive((SELECT realtime.topic())))
  );

COMMIT;

-- Rollback (ratings already received are lost; app_metadata.branch_id stays):
--   BEGIN;
--   DROP POLICY excellence_receive ON realtime.messages;
--   DROP FUNCTION public.excellence_can_receive(text);
--   DROP TRIGGER worker_work_reports_signal_branch ON public.worker_work_reports;
--   DROP FUNCTION public.worker_work_reports_signal_branch();
--   DROP INDEX public.worker_work_reports_worker_completed_idx;
--   DROP TRIGGER worker_work_reports_rating_insert ON public.worker_work_reports;
--   DROP FUNCTION public.worker_work_reports_rating_insert();
--   DROP TRIGGER worker_work_reports_rating_snapshot ON public.worker_work_reports;
--   DROP FUNCTION public.worker_work_reports_rating_snapshot();
--   ALTER TABLE public.worker_work_reports DROP CONSTRAINT worker_work_reports_rating, DROP COLUMN rating;
--   DROP TABLE public.worker_task_ratings;
--   COMMIT;
