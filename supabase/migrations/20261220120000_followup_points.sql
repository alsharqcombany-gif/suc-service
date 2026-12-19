-- Follow-up evaluates each approved task with 0–10 points.
--
-- Decided by the user on 2026-12-19: instead of an optional 1–10 rating,
-- Follow-up gives each task 0–10 whole points, required when approving
-- (required by the app, `features/work/actions.ts`, so an app version
-- deployed before this one keeps approving without points). The points join
-- the evaluation's task points (features/excellence/evaluation.ts). The
-- separate "task ratings" criterion and its rating source (the Admin's
-- task-type rating or Follow-up's) were removed.
--
-- Contents:
--   1. worker_work_reports.followup_rating CHECK: 0–10 (approved tasks only,
--      as before). The column keeps its name; it now holds points.
--   2. Stored evaluations: the "ratings" criterion entry is dropped (the app
--      ignores it; none was enabled in suc-services when written).
--
-- Access model unchanged: server-only (service_role); the app authorizes
-- `work:review` and `evaluations:manage`.
--
-- Requires 20261220110000. Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Follow-up's points: 0–10 ─────────────────────────────────────────────
ALTER TABLE public.worker_work_reports DROP CONSTRAINT IF EXISTS worker_work_reports_followup_rating;
ALTER TABLE public.worker_work_reports
  ADD CONSTRAINT worker_work_reports_followup_rating CHECK (followup_rating IS NULL OR (followup_rating BETWEEN 0 AND 10 AND status = 'approved'));

-- ── 2. Stored evaluations: no ratings criterion ─────────────────────────────
UPDATE public.branch_evaluations SET criteria = criteria - 'ratings' WHERE criteria ? 'ratings';

COMMIT;

-- Rollback (tasks given 0 points must be cleared first; the dropped ratings
-- entries read as off in the older app):
--   BEGIN;
--   ALTER TABLE public.worker_work_reports DISABLE TRIGGER USER;
--   UPDATE public.worker_work_reports SET followup_rating = NULL WHERE followup_rating = 0;
--   ALTER TABLE public.worker_work_reports ENABLE TRIGGER USER;
--   ALTER TABLE public.worker_work_reports DROP CONSTRAINT IF EXISTS worker_work_reports_followup_rating;
--   ALTER TABLE public.worker_work_reports ADD CONSTRAINT worker_work_reports_followup_rating
--     CHECK (followup_rating IS NULL OR (followup_rating BETWEEN 1 AND 10 AND status = 'approved'));
--   COMMIT;
