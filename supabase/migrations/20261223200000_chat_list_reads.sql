-- Chat lists: the same rows with far less work (2026-12-23). Both functions keep their results, checks and grants.
--
-- admin_communication_contacts: looked for the caller's direct conversation, and asked who may talk with whom, once
-- per account. Now the caller's direct conversations are read once, and admin_communication_pair_allowed (still the
-- only place with the rule) is asked once per role and branch, which is all the rule depends on. If the rule ever
-- depends on the person, `reach` below must ask per account again.
--
-- chat_group_list: swept every group of the caller on every read, holding a lock per group until the end. Now it
-- first looks, without a lock, for a member who no longer fits (the three things chat_group_sweep corrects), and
-- sweeps only those groups. Opening, sending to and joining a group still sweep it as before.
-- Safe to re-run. Rollback: re-create admin_communication_contacts and chat_group_list from
-- 20261223100000_chat_archive_moderation.sql.

BEGIN;

CREATE OR REPLACE FUNCTION public.admin_communication_contacts()
RETURNS TABLE(id uuid, full_name text, username text, role text, last_message_body text, last_message_at timestamptz, last_message_mine boolean, last_message_kind text, unread_count integer, last_message_deleted boolean, archived boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
BEGIN
  RETURN QUERY
  WITH accounts AS MATERIALIZED (
    SELECT u.id, u.raw_app_meta_data AS app, u.raw_user_meta_data AS person,
           u.raw_app_meta_data ->> 'role' AS role, u.raw_app_meta_data ->> 'branch_id' AS branch
    FROM auth.users u
    WHERE u.id <> v_caller AND u.deleted_at IS NULL
      AND public.admin_communication_role_allowed(u.raw_app_meta_data ->> 'role')
  ),
  reach AS MATERIALIZED (
    SELECT k.role, k.branch
    FROM (SELECT DISTINCT ON (a.role, a.branch) a.role, a.branch, a.id FROM accounts a ORDER BY a.role, a.branch, a.id) k
    WHERE coalesce(public.admin_communication_pair_allowed(v_caller, k.id), false)
  ),
  -- The caller's direct conversation per contact (the oldest, exactly two people): admin_communication_direct_conversation.
  direct AS MATERIALIZED (
    SELECT DISTINCT ON (other.user_id) other.user_id AS contact, c.id AS conversation, me.last_read_at, me.archived_at
    FROM public.conversation_participants me
    JOIN public.conversations c ON c.id = me.conversation_id AND c.kind = 'direct'
    JOIN public.conversation_participants other ON other.conversation_id = c.id AND other.user_id <> v_caller
    WHERE me.user_id = v_caller
      AND (SELECT count(*) FROM public.conversation_participants p WHERE p.conversation_id = c.id) = 2
    ORDER BY other.user_id, c.created_at, c.id
  )
  SELECT a.id,
         public.account_display_name(a.app, a.person),
         nullif(a.app ->> 'username', ''),
         a.role,
         CASE WHEN m.deleted_at IS NULL THEN left(m.body, 200) ELSE '' END,
         m.created_at,
         m.sender_id = v_caller,
         CASE WHEN m.deleted_at IS NULL THEN m.attachment_kind END,
         coalesce(unread.total, 0),
         m.deleted_at IS NOT NULL,
         m.conversation_id IS NOT NULL AND d.archived_at IS NOT NULL
  FROM accounts a
  JOIN reach r ON r.role = a.role AND r.branch IS NOT DISTINCT FROM a.branch
  LEFT JOIN direct d ON d.contact = a.id
  LEFT JOIN LATERAL (
    SELECT msg.conversation_id, msg.body, msg.created_at, msg.sender_id, msg.attachment_kind, msg.deleted_at
    FROM public.messages msg
    WHERE msg.conversation_id = d.conversation
    ORDER BY msg.created_at DESC, msg.id DESC
    LIMIT 1
  ) m ON true
  -- Uses messages_sender_idx (conversation_id, sender_id, created_at DESC).
  LEFT JOIN LATERAL (
    SELECT count(*)::integer AS total
    FROM public.messages incoming
    WHERE incoming.conversation_id = m.conversation_id
      AND incoming.sender_id = a.id
      AND incoming.deleted_at IS NULL
      AND (d.last_read_at IS NULL OR incoming.created_at > d.last_read_at)
  ) unread ON true
  ORDER BY m.created_at DESC NULLS LAST, 2 NULLS LAST, 3
  LIMIT 1000;
END;
$$;

CREATE OR REPLACE FUNCTION public.chat_group_list(p_archived boolean DEFAULT false)
RETURNS TABLE(id uuid, name text, branch_id uuid, branch_name text, member_count integer, is_member boolean, created_at timestamptz, archived_at timestamptz, last_message_at timestamptz, last_message_body text, last_message_kind text, last_message_sender_id uuid, last_message_event text, last_message_deleted boolean, unread_count integer, archived boolean)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_is_admin boolean := (SELECT public.request_app_role()) = 'admin'
    AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_caller AND u.raw_app_meta_data ->> 'role' = 'admin');
  v_group uuid;
  v_branch uuid;
BEGIN
  FOR v_group, v_branch IN
    SELECT c.id, c.branch_id FROM public.conversation_participants p
    JOIN public.conversations c ON c.id = p.conversation_id AND c.kind = 'group'
    WHERE p.user_id = v_caller AND c.branch_id IS NOT NULL
  LOOP
    -- Sweep only where it would change something: a member who no longer belongs, a member whose role or branch
    -- changed since joining, or two members who may not talk with each other.
    IF EXISTS (
         SELECT 1 FROM public.conversation_participants p LEFT JOIN auth.users u ON u.id = p.user_id
         WHERE p.conversation_id = v_group
           AND (p.role_at_join IS DISTINCT FROM u.raw_app_meta_data ->> 'role'
             OR p.branch_at_join IS DISTINCT FROM public.account_branch_id(p.user_id)
             OR NOT public.chat_group_account_eligible(p.user_id, v_branch)))
       OR public.chat_group_conflict(ARRAY(SELECT p.user_id FROM public.conversation_participants p WHERE p.conversation_id = v_group))
    THEN
      PERFORM public.chat_group_sweep(v_group);
    END IF;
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

COMMIT;
