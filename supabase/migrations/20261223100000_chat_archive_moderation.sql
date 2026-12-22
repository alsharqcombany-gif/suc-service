-- Chat archive and Admin moderation (user decisions 2026-12-22).
--
--   1. Personal archive (WhatsApp style): each member may archive a chat (direct or group) for
--      themselves only (conversation_participants.archived_at). An archived chat leaves the main
--      list for the Archive section; a new message keeps it archived but still notifies and still
--      counts as unread (decision 12). Archiving needs an existing conversation the caller may open.
--   2. Only Admin edits or deletes messages, any participant's (decision 13), in direct chats too:
--      the Admin must take part in the conversation, the other person must still be in reach, and
--      the previous text goes to message_revisions. Deleted: hidden text and file, row kept, marked.
--      Developer and every other role: never (chat_group_require_admin refuses them).
--   3. Direct reads return `edited` / `deleted` and never a deleted message's text or file (also in
--      quotes and list previews); unread counts skip deleted messages; thread_since also returns
--      messages edited or deleted since `after`, so open threads show the change live.
--   4. chat_group_list gains `archived` (personal); chat_group_mark_read returns whether it marked a
--      group (the Notifications action then knows whether the id was a group).
--   5. Live: an edit or delete in a direct chat signals both people ('changed', with `with`).
--
-- Group-level closing (Admin, read-only for everyone) is conversations.archived_at from
-- 20261222210000 and is unchanged; the app calls it "close".
-- Requires 20261222210000_group_chats.sql. Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Personal archive ─────────────────────────────────────────────────────
ALTER TABLE public.conversation_participants ADD COLUMN IF NOT EXISTS archived_at timestamptz;

-- p_id: a group the caller is in, or a contact the caller has a direct conversation with.
CREATE OR REPLACE FUNCTION public.chat_archive_set(p_id uuid, p_archived boolean)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_conversation uuid;
BEGIN
  IF p_archived IS NULL OR p_id IS NULL THEN
    RAISE EXCEPTION 'invalid' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = p_id AND c.kind = 'group') THEN
    IF public.chat_group_member_since(p_id, v_caller) IS NULL THEN
      RAISE EXCEPTION 'not a member' USING ERRCODE = '42501';
    END IF;
    v_conversation := p_id;
  ELSE
    PERFORM public.admin_communication_require_contact(v_caller, p_id);
    v_conversation := public.admin_communication_direct_conversation(v_caller, p_id);
    IF v_conversation IS NULL THEN
      RAISE EXCEPTION 'no conversation' USING ERRCODE = 'P0002';
    END IF;
  END IF;
  UPDATE public.conversation_participants p
  SET archived_at = CASE WHEN p_archived THEN coalesce(p.archived_at, now()) END
  WHERE p.conversation_id = v_conversation AND p.user_id = v_caller;
  -- The caller's other tabs and devices move the chat too.
  PERFORM public.live_send('live:user:' || v_caller::text, 'messages', 'archive:' || p_id::text,
    jsonb_build_object('event', 'archive', 'by', v_caller, 'chat', p_id));
END;
$$;
REVOKE ALL ON FUNCTION public.chat_archive_set(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_archive_set(uuid, boolean) TO authenticated;

-- ── 2. Admin edits and deletes direct messages ──────────────────────────────
-- The direct message p_message, if the caller is an Admin taking part and the other person is in reach.
CREATE OR REPLACE FUNCTION public.admin_communication_moderated_message(p_message uuid, p_caller uuid)
RETURNS public.messages
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_message public.messages;
  v_other uuid;
BEGIN
  SELECT m.* INTO v_message
  FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id AND c.kind = 'direct'
  WHERE m.id = p_message
    AND EXISTS (SELECT 1 FROM public.conversation_participants p WHERE p.conversation_id = m.conversation_id AND p.user_id = p_caller);
  IF v_message.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  SELECT p.user_id INTO v_other FROM public.conversation_participants p
  WHERE p.conversation_id = v_message.conversation_id AND p.user_id <> p_caller LIMIT 1;
  PERFORM public.admin_communication_require_contact(p_caller, v_other);
  IF v_message.event IS NOT NULL THEN
    RAISE EXCEPTION 'invalid message' USING ERRCODE = '23514';
  END IF;
  RETURN v_message;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_moderated_message(uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.admin_communication_edit_message(p_message uuid, p_body text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.chat_group_require_admin();
  v_old public.messages := public.admin_communication_moderated_message(p_message, v_caller);
  v_body text := btrim(coalesce(p_body, ''));
BEGIN
  IF v_old.deleted_at IS NOT NULL OR char_length(v_body) > 4000 OR (char_length(v_body) = 0 AND v_old.attachment_path IS NULL) THEN
    RAISE EXCEPTION 'invalid message' USING ERRCODE = '23514';
  END IF;
  IF v_body = v_old.body THEN
    RETURN;
  END IF;
  INSERT INTO public.message_revisions (message_id, action, body, revised_by) VALUES (v_old.id, 'edit', v_old.body, v_caller);
  UPDATE public.messages m SET body = v_body, edited_at = now(), edited_by = v_caller WHERE m.id = v_old.id;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_edit_message(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_communication_edit_message(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_communication_delete_message(p_message uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.chat_group_require_admin();
  v_old public.messages := public.admin_communication_moderated_message(p_message, v_caller);
BEGIN
  IF v_old.deleted_at IS NOT NULL THEN
    RETURN;
  END IF;
  INSERT INTO public.message_revisions (message_id, action, body, revised_by) VALUES (v_old.id, 'delete', v_old.body, v_caller);
  UPDATE public.messages m SET deleted_at = now(), deleted_by = v_caller WHERE m.id = v_old.id;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_delete_message(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_communication_delete_message(uuid) TO authenticated;

-- ── 3. Direct reads: edited / deleted, nothing of a deleted message ─────────
DROP FUNCTION IF EXISTS public.admin_communication_messages(uuid);
CREATE FUNCTION public.admin_communication_messages(p_contact uuid)
RETURNS TABLE (
  id uuid, sender_id uuid, body text, created_at timestamptz, attachment_kind text, attachment_path text,
  forwarded boolean, read boolean, reply_id uuid, reply_sender_id uuid, reply_body text, reply_kind text,
  edited boolean, deleted boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_conversation uuid;
  v_contact_read timestamptz;
BEGIN
  PERFORM public.admin_communication_require_contact(v_caller, p_contact);
  v_conversation := public.admin_communication_direct_conversation(v_caller, p_contact);
  IF v_conversation IS NULL THEN
    RETURN;
  END IF;
  SELECT participant.last_read_at INTO v_contact_read
  FROM public.conversation_participants participant
  WHERE participant.conversation_id = v_conversation AND participant.user_id = p_contact;

  RETURN QUERY
  SELECT recent.id, recent.sender_id,
         CASE WHEN recent.deleted_at IS NULL THEN recent.body ELSE '' END,
         recent.created_at,
         CASE WHEN recent.deleted_at IS NULL THEN recent.attachment_kind END,
         CASE WHEN recent.deleted_at IS NULL THEN recent.attachment_path END,
         recent.forwarded,
         recent.sender_id = v_caller AND coalesce(v_contact_read >= recent.created_at, false),
         quoted.id, quoted.sender_id,
         CASE WHEN quoted.deleted_at IS NULL THEN left(quoted.body, 200) ELSE '' END,
         CASE WHEN quoted.deleted_at IS NULL THEN quoted.attachment_kind END,
         recent.edited_at IS NOT NULL, recent.deleted_at IS NOT NULL
  FROM (
    SELECT msg.id, msg.sender_id, msg.body, msg.created_at, msg.attachment_kind, msg.attachment_path, msg.forwarded, msg.reply_to_id,
           msg.edited_at, msg.deleted_at
    FROM public.messages msg
    WHERE msg.conversation_id = v_conversation
    ORDER BY msg.created_at DESC, msg.id DESC
    LIMIT 200
  ) recent
  LEFT JOIN public.messages quoted ON quoted.id = recent.reply_to_id AND quoted.conversation_id = v_conversation
  ORDER BY recent.created_at, recent.id;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_messages(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_communication_messages(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.admin_communication_thread_since(p_contact uuid, p_after timestamptz)
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_conversation uuid;
  v_contact_read timestamptz;
  v_messages jsonb;
  v_from timestamptz := p_after - interval '30 seconds';
BEGIN
  PERFORM public.admin_communication_require_contact(v_caller, p_contact);
  v_conversation := public.admin_communication_direct_conversation(v_caller, p_contact);
  SELECT p.last_read_at INTO v_contact_read FROM public.conversation_participants p
  WHERE p.conversation_id = v_conversation AND p.user_id = p_contact;
  SELECT coalesce(jsonb_agg(to_jsonb(r) ORDER BY r.created_at, r.id), '[]'::jsonb) INTO v_messages
  FROM (
    SELECT m.id, m.sender_id, CASE WHEN m.deleted_at IS NULL THEN m.body ELSE '' END AS body, m.created_at,
           CASE WHEN m.deleted_at IS NULL THEN m.attachment_kind END AS attachment_kind,
           CASE WHEN m.deleted_at IS NULL THEN m.attachment_path END AS attachment_path, m.forwarded,
           m.sender_id = v_caller AND coalesce(v_contact_read >= m.created_at, false) AS read,
           q.id AS reply_id, q.sender_id AS reply_sender_id,
           CASE WHEN q.deleted_at IS NULL THEN left(q.body, 200) ELSE '' END AS reply_body,
           CASE WHEN q.deleted_at IS NULL THEN q.attachment_kind END AS reply_kind,
           m.edited_at IS NOT NULL AS edited, m.deleted_at IS NOT NULL AS deleted
    FROM public.messages m
    LEFT JOIN public.messages q ON q.id = m.reply_to_id AND q.conversation_id = v_conversation
    WHERE m.conversation_id = v_conversation
      AND (m.created_at > v_from OR m.edited_at > v_from OR m.deleted_at > v_from)
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT 200
  ) r;
  RETURN jsonb_build_object('contact_read_at', v_contact_read, 'messages', v_messages);
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_thread_since(uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_communication_thread_since(uuid, timestamptz) TO authenticated;

DROP FUNCTION IF EXISTS public.admin_communication_contacts();
CREATE FUNCTION public.admin_communication_contacts()
RETURNS TABLE (
  id uuid, full_name text, username text, role text, last_message_body text, last_message_at timestamptz,
  last_message_mine boolean, last_message_kind text, unread_count integer, last_message_deleted boolean, archived boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
BEGIN
  RETURN QUERY
  SELECT u.id,
         public.account_display_name(u.raw_app_meta_data, u.raw_user_meta_data),
         nullif(u.raw_app_meta_data ->> 'username', ''),
         u.raw_app_meta_data ->> 'role',
         CASE WHEN m.deleted_at IS NULL THEN left(m.body, 200) ELSE '' END,
         m.created_at,
         m.sender_id = v_caller,
         CASE WHEN m.deleted_at IS NULL THEN m.attachment_kind END,
         coalesce(unread.total, 0),
         m.deleted_at IS NOT NULL,
         me.archived_at IS NOT NULL
  FROM auth.users u
  LEFT JOIN LATERAL (
    SELECT msg.conversation_id, msg.body, msg.created_at, msg.sender_id, msg.attachment_kind, msg.deleted_at
    FROM public.messages msg
    WHERE msg.conversation_id = public.admin_communication_direct_conversation(v_caller, u.id)
    ORDER BY msg.created_at DESC, msg.id DESC
    LIMIT 1
  ) m ON true
  LEFT JOIN public.conversation_participants me ON me.conversation_id = m.conversation_id AND me.user_id = v_caller
  -- Uses messages_sender_idx (conversation_id, sender_id, created_at DESC).
  LEFT JOIN LATERAL (
    SELECT count(*)::integer AS total
    FROM public.messages incoming
    WHERE incoming.conversation_id = me.conversation_id
      AND incoming.sender_id = u.id
      AND incoming.deleted_at IS NULL
      AND (me.last_read_at IS NULL OR incoming.created_at > me.last_read_at)
  ) unread ON true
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

DROP FUNCTION IF EXISTS public.admin_communication_contact(uuid);
CREATE FUNCTION public.admin_communication_contact(p_contact uuid)
RETURNS TABLE (
  id uuid, full_name text, username text, role text, last_message_body text, last_message_at timestamptz,
  last_message_mine boolean, last_message_kind text, unread_count integer, last_message_deleted boolean, archived boolean
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_conversation uuid;
  v_read timestamptz;
  v_archived timestamptz;
BEGIN
  PERFORM public.admin_communication_require_contact(v_caller, p_contact);
  v_conversation := public.admin_communication_direct_conversation(v_caller, p_contact);
  SELECT p.last_read_at, p.archived_at INTO v_read, v_archived FROM public.conversation_participants p
  WHERE p.conversation_id = v_conversation AND p.user_id = v_caller;
  RETURN QUERY
  SELECT u.id, public.account_display_name(u.raw_app_meta_data, u.raw_user_meta_data), nullif(u.raw_app_meta_data ->> 'username', ''),
         u.raw_app_meta_data ->> 'role',
         CASE WHEN m.deleted_at IS NULL THEN left(m.body, 200) ELSE '' END, m.created_at, m.sender_id = v_caller,
         CASE WHEN m.deleted_at IS NULL THEN m.attachment_kind END,
         (SELECT count(*)::integer FROM public.messages i
          WHERE i.conversation_id = v_conversation AND i.sender_id = p_contact AND i.deleted_at IS NULL AND (v_read IS NULL OR i.created_at > v_read)),
         m.deleted_at IS NOT NULL, v_archived IS NOT NULL
  FROM auth.users u
  LEFT JOIN LATERAL (
    SELECT msg.body, msg.created_at, msg.sender_id, msg.attachment_kind, msg.deleted_at FROM public.messages msg
    WHERE msg.conversation_id = v_conversation ORDER BY msg.created_at DESC, msg.id DESC LIMIT 1
  ) m ON true
  WHERE u.id = p_contact;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_contact(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_communication_contact(uuid) TO authenticated;

-- ── 4. Groups: personal archive flag; mark-read tells whether it was a group ─
DROP FUNCTION IF EXISTS public.chat_group_list(boolean);
CREATE FUNCTION public.chat_group_list(p_archived boolean DEFAULT false)
RETURNS TABLE (
  id uuid, name text, branch_id uuid, branch_name text, member_count integer, is_member boolean,
  created_at timestamptz, archived_at timestamptz,
  last_message_at timestamptz, last_message_body text, last_message_kind text, last_message_sender_id uuid,
  last_message_event text, last_message_deleted boolean, unread_count integer, archived boolean
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_is_admin boolean := (SELECT public.request_app_role()) = 'admin'
    AND EXISTS (SELECT 1 FROM auth.users u WHERE u.id = v_caller AND u.raw_app_meta_data ->> 'role' = 'admin');
  v_group uuid;
BEGIN
  FOR v_group IN
    SELECT p.conversation_id FROM public.conversation_participants p
    JOIN public.conversations c ON c.id = p.conversation_id AND c.kind = 'group'
    WHERE p.user_id = v_caller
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
REVOKE ALL ON FUNCTION public.chat_group_list(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_list(boolean) TO authenticated;

DROP FUNCTION IF EXISTS public.chat_group_mark_read(uuid);
CREATE FUNCTION public.chat_group_mark_read(p_group uuid)
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_joined timestamptz := public.chat_group_member_since(p_group, v_caller);
BEGIN
  IF v_joined IS NULL THEN
    RETURN false;
  END IF;
  UPDATE public.conversation_participants AS participant
  SET last_read_at = greatest(coalesce(participant.last_read_at, now()), now())
  WHERE participant.conversation_id = p_group AND participant.user_id = v_caller
    AND EXISTS (
      SELECT 1 FROM public.messages AS message
      WHERE message.conversation_id = p_group AND message.sender_id <> v_caller AND message.event IS NULL
        AND message.created_at >= v_joined
        AND (participant.last_read_at IS NULL OR message.created_at > participant.last_read_at)
    );
  RETURN true;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_mark_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_mark_read(uuid) TO authenticated;

-- ── 5. Live: direct edits and deletes too ───────────────────────────────────
CREATE OR REPLACE FUNCTION public.live_signal_conversation()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_row jsonb := to_jsonb(NEW);
  v_kind text;
  v_detail jsonb;
  v_key text;
  v_people uuid[];
  v_person uuid;
BEGIN
  SELECT c.kind INTO v_kind FROM public.conversations c WHERE c.id = NEW.conversation_id;
  IF TG_TABLE_NAME = 'messages' AND TG_OP = 'UPDATE' THEN
    v_detail := jsonb_build_object('event', 'changed', 'message', v_row -> 'id');
    v_key := 'changed:' || (v_row ->> 'id');
  ELSIF TG_TABLE_NAME = 'messages' THEN
    v_detail := jsonb_build_object('event', 'new', 'by', v_row -> 'sender_id', 'message', v_row -> 'id');
    v_key := v_row ->> 'id';
  ELSE
    v_detail := jsonb_build_object('event', 'read', 'by', v_row -> 'user_id', 'at', v_row -> 'last_read_at');
    v_key := 'read:' || NEW.conversation_id::text;
  END IF;
  SELECT array_agg(p.user_id) INTO v_people FROM public.conversation_participants p WHERE p.conversation_id = NEW.conversation_id;
  FOREACH v_person IN ARRAY coalesce(v_people, '{}') LOOP
    IF v_kind = 'group' THEN
      PERFORM public.live_send('live:user:' || v_person::text, 'messages', v_key, v_detail || jsonb_build_object('group', NEW.conversation_id));
    ELSE
      PERFORM public.live_send('live:user:' || v_person::text, 'messages', v_key,
        v_detail || jsonb_build_object('with', (SELECT o FROM unnest(v_people) AS o WHERE o <> v_person LIMIT 1)));
    END IF;
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'live signal failed: %', SQLSTATE;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.live_signal_conversation() FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (archive marks and edit history are dropped; message rows stay):
--   BEGIN;
--   DROP FUNCTION public.chat_archive_set(uuid, boolean);
--   DROP FUNCTION public.admin_communication_edit_message(uuid, text);
--   DROP FUNCTION public.admin_communication_delete_message(uuid);
--   DROP FUNCTION public.admin_communication_moderated_message(uuid, uuid);
--   -- re-create admin_communication_messages / _contacts from 20261221180000, _thread_since / _contact
--   -- from 20261221210000, chat_group_list / chat_group_mark_read / live_signal_conversation from 20261222210000
--   ALTER TABLE public.conversation_participants DROP COLUMN archived_at;
--   COMMIT;
