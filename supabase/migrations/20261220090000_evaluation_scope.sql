-- Evaluation scope: several branches, or a chosen group of Workers.
--
-- Requested by the user on 2026-12-19: the new-evaluation dialog lets the
-- Admin cover specific branches (several, not just one or all) or assign the
-- evaluation to a number of Workers picked by name, ranked together.
--
-- Contents:
--   1. branch_evaluations.scope ('branches' | 'workers'), branch_ids and
--      worker_ids (uuid arrays). Scope 'branches': branch_ids chosen, empty =
--      every branch, worker_ids empty. Scope 'workers': 1–500 worker_ids,
--      branch_ids empty.
--   2. Existing rows: branch_ids = {branch_id} (or empty for every branch).
--
-- branch_id stays: the app writes the single chosen branch there (NULL
-- otherwise) so the version before this one keeps reading a valid value
-- while both run. Arrays carry no foreign keys: the app checks every id when
-- saving (branch exists / account is a Worker) and skips ids removed later:
-- results show the chosen branches / Workers that still exist (none left =
-- empty results until the Admin edits it). An evaluation of exactly one
-- branch still has branch_id, so deleting that branch deletes it (as before).
--
-- Access model unchanged: server-only (service_role); the app authorizes
-- `evaluations:manage`.
--
-- Requires 20261217150000. Apply BEFORE deploying the app version that uses
-- it; the version before ignores the new columns. Safe to re-run.
-- Rollback: end of file.

BEGIN;

ALTER TABLE public.branch_evaluations
  ADD COLUMN IF NOT EXISTS scope      text   NOT NULL DEFAULT 'branches',
  ADD COLUMN IF NOT EXISTS branch_ids uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS worker_ids uuid[] NOT NULL DEFAULT '{}';

UPDATE public.branch_evaluations
  SET branch_ids = ARRAY[branch_id]
  WHERE branch_id IS NOT NULL AND branch_ids = '{}' AND scope = 'branches';

ALTER TABLE public.branch_evaluations DROP CONSTRAINT IF EXISTS branch_evaluations_scope;
ALTER TABLE public.branch_evaluations
  ADD CONSTRAINT branch_evaluations_scope CHECK (
    array_position(branch_ids, NULL) IS NULL AND array_position(worker_ids, NULL) IS NULL
    AND CASE scope
      WHEN 'branches' THEN cardinality(branch_ids) <= 200 AND cardinality(worker_ids) = 0
      WHEN 'workers'  THEN cardinality(worker_ids) BETWEEN 1 AND 500 AND cardinality(branch_ids) = 0
      ELSE false END);

COMMIT;

-- Rollback (evaluations of several branches or of Workers then read as
-- "every branch" or their single branch_id by the version before):
--   BEGIN;
--   ALTER TABLE public.branch_evaluations DROP CONSTRAINT IF EXISTS branch_evaluations_scope,
--     DROP COLUMN IF EXISTS scope, DROP COLUMN IF EXISTS branch_ids, DROP COLUMN IF EXISTS worker_ids;
--   COMMIT;
