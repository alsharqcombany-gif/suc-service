-- Branches: delete unused branches, and one supervisor per branch
-- (user requests 2026-12-13).
--
--   1. delete_branch(branch, expected updated_at): Admin/Developer only.
--      Deletes a branch only when nothing uses it, so no history is lost:
--        * every table that references branches with ON DELETE RESTRICT
--          (vehicles, maintenance cards, assigned tasks, Vault entries,
--          delays, task types, …) makes the DELETE fail → 'in_use';
--        * the references that would otherwise be silently cleared
--          (ON DELETE SET NULL: trips.destination_branch_id,
--          conversations.branch_id) and accounts held on the branch
--          (auth.users app_metadata.branch_id, not a foreign key) are checked
--          first → 'in_use'.
--      Returns 'deleted' | 'in_use' | 'conflict' (changed since the page was
--      loaded) | 'not_found' | 'forbidden'. A branch in use is deactivated
--      instead (status = 'inactive'), as before.
--      Still no DELETE grant on the table itself: this function is the only
--      way to delete.
--   2. branches_check_supervisor also rejects a supervisor who already leads
--      another branch (SQLSTATE 23P01, 'suc:supervisor_taken'). Like the
--      existing check, it runs only when the supervisor is set or changed, so
--      branches that already share a supervisor (the existing "الرياض" and
--      Al-Yarmouk rows) keep working until one of them is changed. A per-
--      supervisor advisory lock serializes concurrent assignments.
--
-- Safe to re-run. Requires 20261205230000. Rollback: end of file.

BEGIN;

-- ── 1. Delete an unused branch ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.delete_branch(p_branch uuid, p_expected_updated_at timestamptz)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_updated_at timestamptz;
BEGIN
  IF (SELECT public.request_app_role()) IS DISTINCT FROM 'admin'
     AND (SELECT public.request_app_role()) IS DISTINCT FROM 'developer' THEN
    RETURN 'forbidden';
  END IF;

  SELECT b.updated_at INTO v_updated_at FROM public.branches b WHERE b.id = p_branch FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'not_found';
  END IF;
  IF v_updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RETURN 'conflict';
  END IF;

  IF EXISTS (SELECT 1 FROM auth.users u WHERE u.raw_app_meta_data ->> 'branch_id' = p_branch::text)
     OR EXISTS (SELECT 1 FROM public.trips t WHERE t.destination_branch_id = p_branch)
     OR EXISTS (SELECT 1 FROM public.conversations c WHERE c.branch_id = p_branch) THEN
    RETURN 'in_use';
  END IF;

  BEGIN
    DELETE FROM public.branches WHERE id = p_branch;
  EXCEPTION WHEN foreign_key_violation THEN
    RETURN 'in_use';
  END;
  RETURN 'deleted';
END;
$$;
REVOKE ALL ON FUNCTION public.delete_branch(uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.delete_branch(uuid, timestamptz) TO authenticated;

-- ── 2. One supervisor per branch ────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.branches_check_supervisor()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF NEW.supervisor_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.supervisor_id IS DISTINCT FROM OLD.supervisor_id) THEN
    IF NOT EXISTS (
      SELECT 1 FROM auth.users u
      WHERE u.id = NEW.supervisor_id AND u.raw_app_meta_data ->> 'role' = 'supervisor'
    ) THEN
      RAISE EXCEPTION 'branch supervisor must be a Maintenance Supervisor account' USING ERRCODE = '23514';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('public.branches.supervisor:' || NEW.supervisor_id::text));
    IF EXISTS (SELECT 1 FROM public.branches b WHERE b.supervisor_id = NEW.supervisor_id AND b.id <> NEW.id) THEN
      RAISE EXCEPTION 'suc:supervisor_taken' USING ERRCODE = '23P01';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.branches_check_supervisor() FROM PUBLIC, anon, authenticated;

COMMIT;

-- Rollback:
--   BEGIN;
--   DROP FUNCTION public.delete_branch(uuid, timestamptz);
--   CREATE OR REPLACE FUNCTION public.branches_check_supervisor() … (the body
--     from 20261205230000_branches_rls.sql: the role check only);
--   COMMIT;
-- Deleted branches are not restored by the rollback.
