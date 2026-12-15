-- Strict branch isolation for Maintenance Supervisors (user decision 2026-12-15).
--
-- A Maintenance Supervisor works only inside their own server-held branch
-- (`auth.users.raw_app_meta_data ->> 'branch_id'`, which users cannot write):
--   1. Maintenance cards: a card is in scope only when the card's branch AND its
--      vehicle's branch are the supervisor's own branch, in addition to the
--      existing rule (the supervisor supervises the vehicle or the branch).
--      Every card read and write path calls maintenance_card_in_scope (detail,
--      edit, stage, inspection, tasks), so a card ID or URL of another branch
--      is refused in the database, not only hidden in the interface.
--   2. New cards: a supervisor may open a card (and register its vehicle) only
--      in their own branch (QA-PERM-01). Developer (p_unrestricted) unchanged.
--   3. Communications: two Maintenance Supervisors of different branches can no
--      longer list or message each other. Admin, Follow-up and Developer keep
--      contacting everyone, and everyone keeps contacting them.
--
-- Function replacements only: no table, column, row or grant is dropped.
-- Existing data was checked before writing this (2026-12-15): every supervisor
-- has a branch, supervises only their own branch, and every card's branch
-- equals its vehicle's branch, so no legitimately visible card disappears.
-- Safe to re-run.
--
-- Rollback: re-run the definitions of maintenance_card_in_scope and
-- maintenance_card_create from 20261206310000_maintenance_workshops_trips.sql
-- and of admin_communication_require_contact / admin_communication_contacts
-- from 20261206090000_admin_communications.sql, then DROP FUNCTION
-- public.account_branch_id(uuid), public.admin_communication_pair_allowed(uuid, uuid).

BEGIN;

-- ── The account's server-held branch (null when none) ───────────────────────
CREATE OR REPLACE FUNCTION public.account_branch_id(p_user uuid)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN (u.raw_app_meta_data ->> 'branch_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      THEN (u.raw_app_meta_data ->> 'branch_id')::uuid
  END
  FROM auth.users u
  WHERE u.id = p_user;
$$;
REVOKE ALL ON FUNCTION public.account_branch_id(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_branch_id(uuid) TO service_role;

-- ── 1. Card scope: the supervisor's own branch only ─────────────────────────
CREATE OR REPLACE FUNCTION public.maintenance_card_in_scope(p_card uuid, p_actor uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.maintenance_cards c
    JOIN public.vehicles v ON v.id = c.vehicle_id
    JOIN public.branches b ON b.id = c.branch_id
    WHERE c.id = p_card
      AND (v.supervisor_id = p_actor OR b.supervisor_id = p_actor)
      AND c.branch_id = public.account_branch_id(p_actor)
      AND v.branch_id = public.account_branch_id(p_actor)
  );
$$;
REVOKE ALL ON FUNCTION public.maintenance_card_in_scope(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.maintenance_card_in_scope(uuid, uuid) TO service_role;

-- ── 2. New cards: own branch only (unchanged otherwise) ─────────────────────
CREATE OR REPLACE FUNCTION public.maintenance_card_create(
  p_actor uuid, p_unrestricted boolean, p_plate text, p_branch uuid, p_description text,
  p_fault_type text, p_priority text, p_center uuid, p_transport text,
  p_duration numeric, p_cost numeric, p_entry timestamptz, p_follow_up integer,
  p_due timestamptz, p_technicians text[], p_notes text
)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_vehicle public.vehicles%ROWTYPE;
  v_branch public.branches%ROWTYPE;
  v_center public.maintenance_centers%ROWTYPE;
  v_card uuid;
  v_plate text := upper(btrim(regexp_replace(p_plate, '\s+', ' ', 'g')));
  v_desc text := btrim(p_description);
BEGIN
  SELECT * INTO v_branch FROM public.branches WHERE id = p_branch;
  IF NOT FOUND OR v_branch.status = 'inactive' THEN
    RAISE EXCEPTION 'suc:branch' USING ERRCODE = 'P0001';
  END IF;
  -- Branch isolation (2026-12-15): a supervisor opens cards only in their own branch.
  IF NOT p_unrestricted AND p_branch IS DISTINCT FROM public.account_branch_id(p_actor) THEN
    RAISE EXCEPTION 'suc:branch_scope' USING ERRCODE = 'P0001';
  END IF;
  IF p_center IS NOT NULL THEN
    SELECT * INTO v_center FROM public.maintenance_centers WHERE id = p_center;
    IF NOT FOUND OR v_center.status <> 'active' THEN
      RAISE EXCEPTION 'suc:workshop' USING ERRCODE = 'P0001';
    END IF;
    IF v_center.kind = 'internal' AND cardinality(coalesce(p_technicians, '{}')) = 0 THEN
      RAISE EXCEPTION 'suc:technicians' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  SELECT * INTO v_vehicle FROM public.vehicles WHERE upper(plate_number) = v_plate FOR UPDATE;
  IF FOUND THEN
    IF v_vehicle.branch_id <> p_branch THEN
      RAISE EXCEPTION 'suc:branch_mismatch' USING ERRCODE = 'P0001';
    END IF;
    IF NOT p_unrestricted
       AND v_vehicle.supervisor_id IS DISTINCT FROM p_actor
       AND v_branch.supervisor_id IS DISTINCT FROM p_actor
       AND v_vehicle.supervisor_id IS NOT NULL THEN
      RAISE EXCEPTION 'suc:vehicle_scope' USING ERRCODE = 'P0001';
    END IF;
    IF v_vehicle.supervisor_id IS NULL THEN
      UPDATE public.vehicles SET supervisor_id = p_actor WHERE id = v_vehicle.id;
      INSERT INTO public.vehicle_supervisor_assignments (vehicle_id, previous_supervisor_id, new_supervisor_id, reason, changed_by)
      VALUES (v_vehicle.id, NULL, p_actor, 'إسناد عند إنشاء بطاقة صيانة', p_actor);
    END IF;
  ELSE
    INSERT INTO public.vehicles (branch_id, plate_number, supervisor_id)
    VALUES (p_branch, v_plate, p_actor)
    RETURNING * INTO v_vehicle;
    INSERT INTO public.vehicle_supervisor_assignments (vehicle_id, previous_supervisor_id, new_supervisor_id, reason, changed_by)
    VALUES (v_vehicle.id, NULL, p_actor, 'إسناد عند تسجيل المركبة', p_actor);
  END IF;

  BEGIN
    INSERT INTO public.maintenance_cards (
      vehicle_id, branch_id, maintenance_center_id, title, description, fault_type, priority,
      transport_by, expected_duration_hours, estimated_cost_sar, workshop_entry_at,
      follow_up_after_hours, due_at, technicians, notes, opened_by
    ) VALUES (
      v_vehicle.id, p_branch, p_center, left(split_part(v_desc, E'\n', 1), 200), v_desc, p_fault_type, p_priority,
      p_transport, p_duration, p_cost, p_entry, p_follow_up, p_due, coalesce(p_technicians, '{}'), p_notes, p_actor
    ) RETURNING id INTO v_card;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'suc:open_card_exists' USING ERRCODE = 'P0001';
  END;

  INSERT INTO public.maintenance_card_events (card_id, actor_id, kind, to_stage) VALUES (v_card, p_actor, 'created', 'detected');
  PERFORM public.maintenance_card_notify(v_card, p_actor, 'created');
  RETURN v_card;
END;
$$;
REVOKE ALL ON FUNCTION public.maintenance_card_create(uuid, boolean, text, uuid, text, text, text, uuid, text, numeric, numeric, timestamptz, integer, timestamptz, text[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.maintenance_card_create(uuid, boolean, text, uuid, text, text, text, uuid, text, numeric, numeric, timestamptz, integer, timestamptz, text[], text) TO service_role;

-- ── 3. Communications: supervisors only reach supervisors of their own branch ─
-- True when the two accounts may talk: always unless both are Maintenance
-- Supervisors, who must then share a (non-null) branch.
CREATE OR REPLACE FUNCTION public.admin_communication_pair_allowed(p_caller uuid, p_contact uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT CASE
    WHEN coalesce(a.raw_app_meta_data ->> 'role', '') = 'supervisor' AND coalesce(b.raw_app_meta_data ->> 'role', '') = 'supervisor'
      THEN public.account_branch_id(a.id) IS NOT NULL AND public.account_branch_id(a.id) = public.account_branch_id(b.id)
    ELSE true
  END
  FROM auth.users a, auth.users b
  WHERE a.id = p_caller AND b.id = p_contact;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_pair_allowed(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Raises 42501 unless p_contact is another existing account with an eligible role in reach of the caller.
CREATE OR REPLACE FUNCTION public.admin_communication_require_contact(p_caller uuid, p_contact uuid)
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_contact IS NULL OR p_contact = p_caller OR NOT EXISTS (
    SELECT 1 FROM auth.users u
    WHERE u.id = p_contact
      AND u.deleted_at IS NULL
      AND public.admin_communication_role_allowed(u.raw_app_meta_data ->> 'role')
  ) OR NOT coalesce(public.admin_communication_pair_allowed(p_caller, p_contact), false) THEN
    RAISE EXCEPTION 'contact not allowed' USING ERRCODE = '42501';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_require_contact(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_communication_contacts()
RETURNS TABLE (
  id uuid,
  full_name text,
  username text,
  role text,
  last_message_body text,
  last_message_at timestamptz,
  last_message_mine boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
BEGIN
  RETURN QUERY
  SELECT u.id,
         nullif(btrim(u.raw_user_meta_data ->> 'full_name'), ''),
         nullif(u.raw_app_meta_data ->> 'username', ''),
         u.raw_app_meta_data ->> 'role',
         left(m.body, 200),
         m.created_at,
         m.sender_id = v_caller
  FROM auth.users u
  LEFT JOIN LATERAL (
    SELECT msg.body, msg.created_at, msg.sender_id
    FROM public.messages msg
    WHERE msg.conversation_id = public.admin_communication_direct_conversation(v_caller, u.id)
    ORDER BY msg.created_at DESC, msg.id DESC
    LIMIT 1
  ) m ON true
  WHERE u.id <> v_caller
    AND u.deleted_at IS NULL
    AND public.admin_communication_role_allowed(u.raw_app_meta_data ->> 'role')
    AND coalesce(public.admin_communication_pair_allowed(v_caller, u.id), false)
  ORDER BY m.created_at DESC NULLS LAST, 2 NULLS LAST, 3
  LIMIT 1000;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_contacts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_communication_contacts() TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
