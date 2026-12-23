-- Group chats are not tied to a branch (user decision 2026-12-23).
--
-- An Admin makes a group of whoever they choose: every branch's supervisors, supervisors with workers, and so on.
--   * No group branch: members may be of any branch, or of none (Follow-up and Applications may now be members).
--   * Two members no longer need to be allowed to message each other directly. Direct chats keep their own rule
--     (admin_communication_pair_allowed is unchanged): being in a group together opens no direct chat.
-- Unchanged: only Admin makes and manages groups; the Developer is never a member; an Admin joins before reading;
-- new members see only what is written from then on; at most 100 members; deleted accounts are swept out.
--
-- Existing groups lose their branch (it would be shown as a limit that no longer exists, and it blocked deleting
-- the branch). Their members and messages are untouched. The three-argument chat_group_create stays for the app
-- version still deployed; it ignores the branch.
-- Safe to re-run. Rollback: re-create the functions from 20261222210000_group_chats.sql and chat_group_list from
-- 20261223200000_chat_list_reads.sql; groups made since then first need a branch and members of that branch only.

BEGIN;

ALTER TABLE public.conversations DROP CONSTRAINT IF EXISTS conversations_group_shape;
ALTER TABLE public.conversations ADD CONSTRAINT conversations_group_shape CHECK (
  (kind = 'direct' AND archived_at IS NULL AND archived_by IS NULL)
  OR (kind = 'group' AND subject IS NOT NULL AND char_length(btrim(subject)) BETWEEN 1 AND 80)
);
UPDATE public.conversations SET branch_id = NULL WHERE kind = 'group' AND branch_id IS NOT NULL;

-- Whether an account may be in a group: every role but the Developer.
CREATE OR REPLACE FUNCTION public.chat_group_account_eligible(p_user uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM auth.users u
    WHERE u.id = p_user AND u.deleted_at IS NULL
      AND u.raw_app_meta_data ->> 'role' IN ('admin', 'followup', 'supervisor', 'worker', 'driver', 'carwash', 'applications')
  );
$$;
REVOKE ALL ON FUNCTION public.chat_group_account_eligible(uuid) FROM PUBLIC, anon, authenticated;

-- Takes out members who no longer belong (called before each read and send). Returns the group's id, or NULL
-- when p_group is not a group.
CREATE OR REPLACE FUNCTION public.chat_group_sweep(p_group uuid)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_member uuid;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = p_group AND c.kind = 'group') THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('chat_group:' || p_group::text, 0));
  FOR v_member IN
    SELECT p.user_id FROM public.conversation_participants p
    WHERE p.conversation_id = p_group AND NOT public.chat_group_account_eligible(p.user_id)
  LOOP
    PERFORM public.chat_group_drop(p_group, v_member, v_member, 'auto_removed');
  END LOOP;
  RETURN p_group;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_sweep(uuid) FROM PUBLIC, anon, authenticated;

-- Members to add, checked together: distinct, not in p_current, eligible. Raises on any problem (nothing is added).
CREATE OR REPLACE FUNCTION public.chat_group_check_new_members(p_current uuid[], p_new uuid[])
RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_new uuid[] := ARRAY(SELECT DISTINCT m FROM unnest(coalesce(p_new, '{}')) m WHERE m IS NOT NULL AND NOT (m = ANY (p_current)));
BEGIN
  IF cardinality(p_current) + cardinality(v_new) > 100 THEN
    RAISE EXCEPTION 'group too large' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_new) m WHERE NOT public.chat_group_account_eligible(m)) THEN
    RAISE EXCEPTION 'member not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN v_new;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_check_new_members(uuid[], uuid[]) FROM PUBLIC, anon, authenticated;

-- Admin only: a new group, with the caller as its first member.
CREATE OR REPLACE FUNCTION public.chat_group_create(p_name text, p_members uuid[])
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.chat_group_require_admin();
  v_name text := btrim(coalesce(p_name, ''));
  v_members uuid[];
  v_group uuid;
BEGIN
  IF char_length(v_name) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION 'invalid name' USING ERRCODE = '23514';
  END IF;
  v_members := public.chat_group_check_new_members(ARRAY[v_caller], p_members);
  IF cardinality(v_members) = 0 THEN
    RAISE EXCEPTION 'no members' USING ERRCODE = '23514';
  END IF;
  INSERT INTO public.conversations (kind, subject, created_by) VALUES ('group', v_name, v_caller) RETURNING id INTO v_group;
  PERFORM public.chat_group_add_rows(v_group, ARRAY[v_caller] || v_members, v_caller);
  INSERT INTO public.messages (conversation_id, sender_id, body, event) VALUES (v_group, v_caller, v_name, 'created');
  RETURN v_group;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_create(text, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_create(text, uuid[]) TO authenticated;

-- For the app version still deployed; drop it once that version is gone.
CREATE OR REPLACE FUNCTION public.chat_group_create(p_name text, p_branch uuid, p_members uuid[])
RETURNS uuid
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  SELECT public.chat_group_create(p_name, p_members);
$$;
REVOKE ALL ON FUNCTION public.chat_group_create(text, uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_create(text, uuid, uuid[]) TO authenticated;

-- Admin only: join an active group (visible system line). No history before now.
CREATE OR REPLACE FUNCTION public.chat_group_join(p_group uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.chat_group_require_admin();
BEGIN
  IF public.chat_group_sweep(p_group) IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = p_group AND c.archived_at IS NOT NULL) THEN
    RAISE EXCEPTION 'group archived' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT 1 FROM public.conversation_participants p WHERE p.conversation_id = p_group AND p.user_id = v_caller) THEN
    RETURN;
  END IF;
  PERFORM public.chat_group_check_new_members(
    ARRAY(SELECT p.user_id FROM public.conversation_participants p WHERE p.conversation_id = p_group), ARRAY[v_caller]);
  PERFORM public.chat_group_add_rows(p_group, ARRAY[v_caller], v_caller);
  INSERT INTO public.messages (conversation_id, sender_id, body, event, event_target) VALUES (p_group, v_caller, '', 'joined', v_caller);
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_join(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_join(uuid) TO authenticated;

-- Admin member only: add members.
CREATE OR REPLACE FUNCTION public.chat_group_add_members(p_group uuid, p_members uuid[])
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.chat_group_require_admin();
  v_new uuid[];
  v_member uuid;
BEGIN
  PERFORM public.chat_group_require_writer(p_group, v_caller, true);
  v_new := public.chat_group_check_new_members(
    ARRAY(SELECT p.user_id FROM public.conversation_participants p WHERE p.conversation_id = p_group), p_members);
  PERFORM public.chat_group_add_rows(p_group, v_new, v_caller);
  FOREACH v_member IN ARRAY v_new LOOP
    INSERT INTO public.messages (conversation_id, sender_id, body, event, event_target) VALUES (p_group, v_caller, '', 'added', v_member);
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_add_members(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_add_members(uuid, uuid[]) TO authenticated;

-- Admin only: accounts that could be added to a new group (p_group NULL) or to a group the caller is in.
-- p_branch: only that branch (sent by the app version still deployed). p_selected: left out of the answer.
DROP FUNCTION IF EXISTS public.chat_group_candidates(uuid, uuid, uuid[]);
CREATE FUNCTION public.chat_group_candidates(p_branch uuid DEFAULT NULL, p_group uuid DEFAULT NULL, p_selected uuid[] DEFAULT '{}')
RETURNS TABLE (id uuid, full_name text, username text, role text, branch_id uuid, branch_name text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_caller uuid := public.chat_group_require_admin();
  v_out uuid[] := ARRAY[v_caller] || coalesce(p_selected, '{}');
BEGIN
  IF p_group IS NOT NULL THEN
    PERFORM public.chat_group_require_writer(p_group, v_caller, true);
    v_out := v_out || ARRAY(SELECT p.user_id FROM public.conversation_participants p WHERE p.conversation_id = p_group);
  END IF;
  RETURN QUERY
  SELECT u.id, public.account_display_name(u.raw_app_meta_data, u.raw_user_meta_data), nullif(u.raw_app_meta_data ->> 'username', ''),
         u.raw_app_meta_data ->> 'role', b.id, b.name
  FROM auth.users u
  LEFT JOIN public.branches b ON b.id = public.account_branch_id(u.id)
  WHERE NOT (u.id = ANY (v_out))
    AND (u.banned_until IS NULL OR u.banned_until <= now())
    AND (p_branch IS NULL OR p_group IS NOT NULL OR b.id = p_branch)
    AND public.chat_group_account_eligible(u.id)
  ORDER BY 2 NULLS LAST, 3
  LIMIT 1000;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_candidates(uuid, uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_candidates(uuid, uuid, uuid[]) TO authenticated;

-- Current members (members only), now with the branch name: members may share a name across branches.
DROP FUNCTION IF EXISTS public.chat_group_members(uuid);
CREATE FUNCTION public.chat_group_members(p_group uuid)
RETURNS TABLE (id uuid, full_name text, username text, role text, branch_id uuid, joined_at timestamptz, added_by uuid, branch_name text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
BEGIN
  IF public.chat_group_member_since(p_group, v_caller) IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT u.id, public.account_display_name(u.raw_app_meta_data, u.raw_user_meta_data), nullif(u.raw_app_meta_data ->> 'username', ''),
         u.raw_app_meta_data ->> 'role', b.id, p.joined_at, p.added_by, b.name
  FROM public.conversation_participants p
  JOIN auth.users u ON u.id = p.user_id
  LEFT JOIN public.branches b ON b.id = public.account_branch_id(u.id)
  WHERE p.conversation_id = p_group
  ORDER BY p.joined_at, u.id;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_members(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_members(uuid) TO authenticated;

-- As in 20261223200000, with the simpler check.
CREATE OR REPLACE FUNCTION public.chat_group_list(p_archived boolean DEFAULT false)
RETURNS TABLE(id uuid, name text, branch_id uuid, branch_name text, member_count integer, is_member boolean, created_at timestamptz, archived_at timestamptz, last_message_at timestamptz, last_message_body text, last_message_kind text, last_message_sender_id uuid, last_message_event text, last_message_deleted boolean, unread_count integer, archived boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_is_admin boolean := (SELECT public.request_app_role()) = 'admin'
    AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_caller AND u.raw_app_meta_data ->> 'role' = 'admin');
  v_group uuid;
BEGIN
  -- Sweep (which locks the group) only where a member no longer belongs.
  FOR v_group IN
    SELECT c.id FROM public.conversation_participants me
    JOIN public.conversations c ON c.id = me.conversation_id AND c.kind = 'group'
    WHERE me.user_id = v_caller
      AND EXISTS (SELECT 1 FROM public.conversation_participants p
                  WHERE p.conversation_id = c.id AND NOT public.chat_group_account_eligible(p.user_id))
  LOOP
    PERFORM public.chat_group_sweep(v_group);
  END LOOP;

  RETURN QUERY
  SELECT c.id, c.subject, c.branch_id, b.name,
         (SELECT count(*)::integer FROM public.conversation_participants a WHERE a.conversation_id = c.id),
         me.user_id IS NOT NULL, c.created_at, c.archived_at,
         m.created_at, left(m.body, 200), m.attachment_kind, m.sender_id, m.event, m.deleted,
         coalesce(unread.total, 0), me.archived_at IS NOT NULL
  FROM public.conversations c
  LEFT JOIN public.branches b ON b.id = c.branch_id
  LEFT JOIN public.conversation_participants me ON me.conversation_id = c.id AND me.user_id = v_caller
  LEFT JOIN LATERAL (
    SELECT msg.created_at, CASE WHEN msg.deleted_at IS NULL THEN msg.body ELSE '' END AS body,
           CASE WHEN msg.deleted_at IS NULL THEN msg.attachment_kind END AS attachment_kind,
           msg.sender_id, msg.event, msg.deleted_at IS NOT NULL AS deleted
    FROM public.messages msg
    WHERE me.user_id IS NOT NULL AND msg.conversation_id = c.id AND msg.created_at >= me.joined_at
    ORDER BY msg.created_at DESC, msg.id DESC
    LIMIT 1
  ) m ON true
  LEFT JOIN LATERAL (
    SELECT count(*)::integer AS total
    FROM public.messages i
    WHERE me.user_id IS NOT NULL AND i.conversation_id = c.id AND i.sender_id <> v_caller
      AND i.event IS NULL AND i.deleted_at IS NULL AND i.created_at >= me.joined_at
      AND (me.last_read_at IS NULL OR i.created_at > me.last_read_at)
  ) unread ON true
  WHERE c.kind = 'group'
    AND (c.archived_at IS NOT NULL) = coalesce(p_archived, false)
    AND (me.user_id IS NOT NULL OR (v_is_admin AND c.archived_at IS NULL))
  ORDER BY coalesce(m.created_at, c.created_at) DESC, c.id
  LIMIT 500;
END;
$$;

-- The branch and pair rules of groups, no longer used.
DROP FUNCTION IF EXISTS public.chat_group_conflict(uuid[]);
DROP FUNCTION IF EXISTS public.chat_group_check_new_members(uuid, uuid[], uuid[]);
DROP FUNCTION IF EXISTS public.chat_group_account_eligible(uuid, uuid);

INSERT INTO supabase_migrations.schema_migrations (version, name) VALUES ('20261223220000', 'groups_any_branch') ON CONFLICT DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;
