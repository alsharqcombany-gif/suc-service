-- Communications: replies, the "Forwarded" label, read ticks, and unread counts.
--
-- Requested by the user on 2026-12-21 (a chat that feels like WhatsApp):
--   * messages.reply_to_id  the message this one answers (same conversation only)
--   * messages.forwarded    the message was forwarded from another conversation
--   * admin_communication_messages also returns both, the quoted message, and
--     whether the contact has read each of the caller's messages (from the
--     existing conversation_participants.last_read_at)
--   * admin_communication_contacts also returns the unread count per contact
--
-- Who may talk to whom is unchanged: every function keeps the same
-- admin_communication_require_caller / _require_contact checks. Forwarding is an
-- ordinary send to an allowed contact; the server reads the original through
-- admin_communication_messages with the sender's own session, so only a message
-- the sender can see can be forwarded. A forwarded file is a new copy in the
-- sender's folder (one file per message, as before).
--
-- Additive: existing rows get forwarded = false and no reply. The new arguments
-- have defaults and the new result columns come last, so the app version
-- deployed before this migration keeps working after it (and the new app works
-- before it, without replies, forwarding, ticks, and unread counts).
--
-- Safe to re-run. Requires 20261217140000 and 20261220230000.
-- Rollback (replies and labels already stored are lost, messages are kept):
--   BEGIN;
--   DROP FUNCTION public.admin_communication_send(uuid, text, uuid, boolean);
--   DROP FUNCTION public.admin_communication_send_attachment(uuid, text, text, uuid, boolean);
--   DROP FUNCTION public.admin_communication_messages(uuid);
--   DROP FUNCTION public.admin_communication_contacts();
--   -- re-create admin_communication_send from 20261206090000, and the other three from 20261217140000
--   ALTER TABLE public.messages DROP COLUMN reply_to_id, DROP COLUMN forwarded;
--   COMMIT;

BEGIN;

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS forwarded   boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS reply_to_id uuid REFERENCES public.messages (id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS messages_reply_to_idx ON public.messages (reply_to_id) WHERE reply_to_id IS NOT NULL;

-- ── Messages with one contact (latest 200, oldest first) ────────────────────
DROP FUNCTION IF EXISTS public.admin_communication_messages(uuid);
CREATE FUNCTION public.admin_communication_messages(p_contact uuid)
RETURNS TABLE (
  id uuid, sender_id uuid, body text, created_at timestamptz, attachment_kind text, attachment_path text,
  forwarded boolean, read boolean, reply_id uuid, reply_sender_id uuid, reply_body text, reply_kind text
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
  SELECT recent.id, recent.sender_id, recent.body, recent.created_at, recent.attachment_kind, recent.attachment_path,
         recent.forwarded,
         recent.sender_id = v_caller AND coalesce(v_contact_read >= recent.created_at, false),
         quoted.id, quoted.sender_id, left(quoted.body, 200), quoted.attachment_kind
  FROM (
    SELECT msg.id, msg.sender_id, msg.body, msg.created_at, msg.attachment_kind, msg.attachment_path, msg.forwarded, msg.reply_to_id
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

-- ── Contacts: now with the caller's unread count ────────────────────────────
DROP FUNCTION IF EXISTS public.admin_communication_contacts();
CREATE FUNCTION public.admin_communication_contacts()
RETURNS TABLE (
  id uuid, full_name text, username text, role text, last_message_body text, last_message_at timestamptz,
  last_message_mine boolean, last_message_kind text, unread_count integer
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
         left(m.body, 200),
         m.created_at,
         m.sender_id = v_caller,
         m.attachment_kind,
         coalesce(unread.total, 0)
  FROM auth.users u
  LEFT JOIN LATERAL (
    SELECT msg.conversation_id, msg.body, msg.created_at, msg.sender_id, msg.attachment_kind
    FROM public.messages msg
    WHERE msg.conversation_id = public.admin_communication_direct_conversation(v_caller, u.id)
    ORDER BY msg.created_at DESC, msg.id DESC
    LIMIT 1
  ) m ON true
  -- Uses messages_sender_idx (conversation_id, sender_id, created_at DESC).
  LEFT JOIN LATERAL (
    SELECT count(*)::integer AS total
    FROM public.conversation_participants me
    JOIN public.messages incoming
      ON incoming.conversation_id = me.conversation_id
     AND incoming.sender_id = u.id
     AND (me.last_read_at IS NULL OR incoming.created_at > me.last_read_at)
    WHERE me.conversation_id = m.conversation_id AND me.user_id = v_caller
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

-- ── Send text ───────────────────────────────────────────────────────────────
DROP FUNCTION IF EXISTS public.admin_communication_send(uuid, text);
CREATE OR REPLACE FUNCTION public.admin_communication_send(p_contact uuid, p_body text, p_reply_to uuid DEFAULT NULL, p_forwarded boolean DEFAULT false)
RETURNS TABLE (id uuid, sender_id uuid, body text, created_at timestamptz)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_body text := btrim(coalesce(p_body, ''));
  v_conversation uuid;
BEGIN
  PERFORM public.admin_communication_require_contact(v_caller, p_contact);
  IF char_length(v_body) NOT BETWEEN 1 AND 4000 THEN
    RAISE EXCEPTION 'invalid message' USING ERRCODE = '23514';
  END IF;

  -- Serializes concurrent first messages between the same two accounts, so
  -- exactly one direct conversation is created.
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'admin_communication:' || least(v_caller, p_contact)::text || ':' || greatest(v_caller, p_contact)::text, 0));

  v_conversation := public.admin_communication_direct_conversation(v_caller, p_contact);
  -- Only a message of this same conversation may be quoted.
  IF p_reply_to IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.messages quoted WHERE quoted.id = p_reply_to AND quoted.conversation_id = v_conversation
  ) THEN
    RAISE EXCEPTION 'invalid reply' USING ERRCODE = '23514';
  END IF;
  IF v_conversation IS NULL THEN
    INSERT INTO public.conversations (created_by) VALUES (v_caller) RETURNING conversations.id INTO v_conversation;
    INSERT INTO public.conversation_participants (conversation_id, user_id)
    VALUES (v_conversation, v_caller), (v_conversation, p_contact);
  END IF;

  RETURN QUERY
  INSERT INTO public.messages AS msg (conversation_id, sender_id, body, reply_to_id, forwarded)
  VALUES (v_conversation, v_caller, v_body, p_reply_to, coalesce(p_forwarded, false))
  RETURNING msg.id, msg.sender_id, msg.body, msg.created_at;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_send(uuid, text, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_communication_send(uuid, text, uuid, boolean) TO authenticated;

-- ── Send with an attachment the server has already stored ───────────────────
DROP FUNCTION IF EXISTS public.admin_communication_send_attachment(uuid, text, text);
CREATE OR REPLACE FUNCTION public.admin_communication_send_attachment(p_contact uuid, p_body text, p_path text, p_reply_to uuid DEFAULT NULL, p_forwarded boolean DEFAULT false)
RETURNS TABLE (id uuid, sender_id uuid, body text, created_at timestamptz, attachment_kind text, attachment_path text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_body text := btrim(coalesce(p_body, ''));
  v_type text;
  v_size bigint;
  v_kind text;
  v_conversation uuid;
BEGIN
  PERFORM public.admin_communication_require_contact(v_caller, p_contact);
  IF char_length(v_body) > 4000
     OR p_path IS NULL
     OR p_path !~ ('^' || v_caller::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|webm|ogg|m4a|mp3)$') THEN
    RAISE EXCEPTION 'invalid message' USING ERRCODE = '23514';
  END IF;

  SELECT o.metadata ->> 'mimetype', (o.metadata ->> 'size')::bigint
  INTO v_type, v_size
  FROM storage.objects o
  WHERE o.bucket_id = 'communication-attachments' AND o.name = p_path;
  v_kind := CASE WHEN v_type LIKE 'image/%' THEN 'image' WHEN v_type LIKE 'audio/%' THEN 'voice' END;
  IF v_kind IS NULL OR v_size IS NULL THEN
    RAISE EXCEPTION 'invalid attachment' USING ERRCODE = '23514';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(
    'admin_communication:' || least(v_caller, p_contact)::text || ':' || greatest(v_caller, p_contact)::text, 0));

  v_conversation := public.admin_communication_direct_conversation(v_caller, p_contact);
  IF p_reply_to IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.messages quoted WHERE quoted.id = p_reply_to AND quoted.conversation_id = v_conversation
  ) THEN
    RAISE EXCEPTION 'invalid reply' USING ERRCODE = '23514';
  END IF;
  IF v_conversation IS NULL THEN
    INSERT INTO public.conversations (created_by) VALUES (v_caller) RETURNING conversations.id INTO v_conversation;
    INSERT INTO public.conversation_participants (conversation_id, user_id)
    VALUES (v_conversation, v_caller), (v_conversation, p_contact);
  END IF;

  RETURN QUERY
  INSERT INTO public.messages AS msg (conversation_id, sender_id, body, attachment_kind, attachment_path, attachment_content_type, attachment_size_bytes, reply_to_id, forwarded)
  VALUES (v_conversation, v_caller, v_body, v_kind, p_path, v_type, v_size::integer, p_reply_to, coalesce(p_forwarded, false))
  RETURNING msg.id, msg.sender_id, msg.body, msg.created_at, msg.attachment_kind, msg.attachment_path;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_send_attachment(uuid, text, text, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_communication_send_attachment(uuid, text, text, uuid, boolean) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
