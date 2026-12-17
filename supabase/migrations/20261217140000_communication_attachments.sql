-- Communications: image and voice-recording messages.
--
-- Requested by the user on 2026-12-17: a conversation message may carry one
-- image (JPEG, PNG, WebP) or one voice recording (WebM, Ogg, MP4/AAC, MP3),
-- each up to 5 MB, with optional text. Who may talk to whom is unchanged: every
-- function below runs the same admin_communication_require_caller /
-- _require_contact checks as text messages (20261217130000 reach rules).
--
-- Files live in the private bucket `communication-attachments`, which has no
-- storage policies: only the server (service role) uploads, after checking the
-- file's bytes, under `<sender id>/<uuid>.<ext>`. The send function takes only
-- that path, accepts it only under the caller's own folder and only if the file
-- exists, and reads the content type and size from storage itself, never from
-- the caller. A file is attached to at most one message (unique index).
-- Reading goes through admin_communication_messages (participants only); the
-- server then signs short-lived URLs for the returned paths.
--
-- A message's text (`body`) stays NOT NULL; it may be empty ('') only when the
-- message has an attachment. Text-only sending (admin_communication_send) is
-- unchanged.
--
-- Safe to re-run. Requires 20261206090000, 20261215090000, 20261216090000
-- (account_display_name), 20261217130000.
-- Rollback (only while no attachment messages exist; empty the bucket first):
--   BEGIN;
--   DROP FUNCTION public.admin_communication_send_attachment(uuid, text, text);
--   -- re-create admin_communication_messages from 20261206090000 and
--   -- admin_communication_contacts from 20261216090000 (DROP first: return types differ)
--   DROP INDEX public.messages_attachment_path_key;
--   ALTER TABLE public.messages DROP CONSTRAINT messages_attachment, DROP CONSTRAINT messages_body_check,
--     ADD CONSTRAINT messages_body_check CHECK (char_length(btrim(body)) BETWEEN 1 AND 4000),
--     DROP COLUMN attachment_kind, DROP COLUMN attachment_path,
--     DROP COLUMN attachment_content_type, DROP COLUMN attachment_size_bytes;
--   DELETE FROM storage.buckets WHERE id = 'communication-attachments';
--   COMMIT;

BEGIN;

-- ── Bucket (private; server reads/writes only) ──────────────────────────────
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('communication-attachments', 'communication-attachments', false, 5242880,
        ARRAY['image/jpeg', 'image/png', 'image/webp', 'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg'])
ON CONFLICT (id) DO UPDATE SET public = false, file_size_limit = EXCLUDED.file_size_limit, allowed_mime_types = EXCLUDED.allowed_mime_types;

-- ── Message columns ─────────────────────────────────────────────────────────
ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS attachment_kind         text,
  ADD COLUMN IF NOT EXISTS attachment_path         text,
  ADD COLUMN IF NOT EXISTS attachment_content_type text,
  ADD COLUMN IF NOT EXISTS attachment_size_bytes   integer;

ALTER TABLE public.messages
  DROP CONSTRAINT IF EXISTS messages_body_check,
  DROP CONSTRAINT IF EXISTS messages_attachment;

ALTER TABLE public.messages
  ADD CONSTRAINT messages_body_check CHECK (
    char_length(body) <= 4000
    AND (char_length(btrim(body)) >= 1 OR attachment_path IS NOT NULL)
  ),
  ADD CONSTRAINT messages_attachment CHECK (
    (attachment_path IS NULL) = (attachment_kind IS NULL)
    AND (attachment_path IS NULL) = (attachment_content_type IS NULL)
    AND (attachment_path IS NULL) = (attachment_size_bytes IS NULL)
    AND (attachment_path IS NULL OR char_length(attachment_path) BETWEEN 10 AND 300)
    AND (attachment_size_bytes IS NULL OR attachment_size_bytes BETWEEN 1 AND 5242880)
    AND (attachment_kind IS NULL
      OR (attachment_kind = 'image' AND attachment_content_type IN ('image/jpeg', 'image/png', 'image/webp'))
      OR (attachment_kind = 'voice' AND attachment_content_type IN ('audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg')))
  );

CREATE UNIQUE INDEX IF NOT EXISTS messages_attachment_path_key ON public.messages (attachment_path) WHERE attachment_path IS NOT NULL;

-- ── Messages with one contact: now with the attachment (latest 200, oldest first)
DROP FUNCTION IF EXISTS public.admin_communication_messages(uuid);
CREATE FUNCTION public.admin_communication_messages(p_contact uuid)
RETURNS TABLE (id uuid, sender_id uuid, body text, created_at timestamptz, attachment_kind text, attachment_path text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_conversation uuid;
BEGIN
  PERFORM public.admin_communication_require_contact(v_caller, p_contact);
  v_conversation := public.admin_communication_direct_conversation(v_caller, p_contact);
  IF v_conversation IS NULL THEN
    RETURN;
  END IF;
  RETURN QUERY
  SELECT recent.id, recent.sender_id, recent.body, recent.created_at, recent.attachment_kind, recent.attachment_path
  FROM (
    SELECT msg.id, msg.sender_id, msg.body, msg.created_at, msg.attachment_kind, msg.attachment_path
    FROM public.messages msg
    WHERE msg.conversation_id = v_conversation
    ORDER BY msg.created_at DESC, msg.id DESC
    LIMIT 200
  ) recent
  ORDER BY recent.created_at, recent.id;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_messages(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_communication_messages(uuid) TO authenticated;

-- ── Contacts: the latest message's attachment kind, for the list preview ────
DROP FUNCTION IF EXISTS public.admin_communication_contacts();
CREATE FUNCTION public.admin_communication_contacts()
RETURNS TABLE (id uuid, full_name text, username text, role text, last_message_body text, last_message_at timestamptz, last_message_mine boolean, last_message_kind text)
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
         m.attachment_kind
  FROM auth.users u
  LEFT JOIN LATERAL (
    SELECT msg.body, msg.created_at, msg.sender_id, msg.attachment_kind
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

-- ── Send with an attachment the server has already stored ───────────────────
CREATE OR REPLACE FUNCTION public.admin_communication_send_attachment(p_contact uuid, p_body text, p_path text)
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
  IF v_conversation IS NULL THEN
    INSERT INTO public.conversations (created_by) VALUES (v_caller) RETURNING conversations.id INTO v_conversation;
    INSERT INTO public.conversation_participants (conversation_id, user_id)
    VALUES (v_conversation, v_caller), (v_conversation, p_contact);
  END IF;

  RETURN QUERY
  INSERT INTO public.messages AS msg (conversation_id, sender_id, body, attachment_kind, attachment_path, attachment_content_type, attachment_size_bytes)
  VALUES (v_conversation, v_caller, v_body, v_kind, p_path, v_type, v_size::integer)
  RETURNING msg.id, msg.sender_id, msg.body, msg.created_at, msg.attachment_kind, msg.attachment_path;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_send_attachment(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_communication_send_attachment(uuid, text, text) TO authenticated;

COMMIT;

NOTIFY pgrst, 'reload schema';
