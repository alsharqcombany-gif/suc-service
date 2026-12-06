-- Admin Communications: direct conversations between Admin and eligible users.
--
-- Who may communicate (requested by the user on 2026-12-06):
--   * The caller must be Admin (or the protected Developer role, which holds
--     every permission in the app).
--   * The other person must hold one of: admin, followup, supervisor,
--     developer. Worker and Driver accounts are never listed, readable, or
--     reachable, whatever ids a client sends.
--
-- The conversation tables stay server-only (no grants to `authenticated`, RLS
-- forced, see 20261205220000). These SECURITY DEFINER functions are the only
-- way a signed-in session reaches them, and each one checks both sides itself.
-- Conversations are direct (exactly two participants); one is created on the
-- first message, never empty.
--
-- The caller's role is read from `app_metadata.role` in the verified JWT; the
-- other person's role from `auth.users.raw_app_meta_data`, which only the
-- service role can change. As in 20261205230000, Postgres cannot see the
-- server-only DEVELOPER_EMAIL, so `developer` is trusted as issued by Auth.
--
-- Safe to re-run. Requires 20261205220000 and 20261205230000 (request_app_role).
-- Applied to suc-services on 2026-12-06 through the SQL editor.
-- Rollback: see the end of this file.

BEGIN;

-- ── Eligibility ─────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_communication_role_allowed(p_role text)
RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT coalesce(p_role IN ('admin', 'followup', 'supervisor', 'developer'), false);
$$;
REVOKE ALL ON FUNCTION public.admin_communication_role_allowed(text) FROM PUBLIC, anon, authenticated;

-- Raises 42501 unless the caller may use Admin Communications.
CREATE OR REPLACE FUNCTION public.admin_communication_require_caller()
RETURNS uuid
LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_caller uuid := auth.uid();
BEGIN
  IF v_caller IS NULL OR coalesce((SELECT public.request_app_role()), '') NOT IN ('admin', 'developer') THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN v_caller;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_require_caller() FROM PUBLIC, anon, authenticated;

-- Raises 42501 unless p_contact is another existing account with an eligible role.
CREATE OR REPLACE FUNCTION public.admin_communication_require_contact(p_caller uuid, p_contact uuid)
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_contact IS NULL OR p_contact = p_caller OR NOT EXISTS (
    SELECT 1 FROM auth.users u
    WHERE u.id = p_contact
      AND u.deleted_at IS NULL
      AND public.admin_communication_role_allowed(u.raw_app_meta_data ->> 'role')
  ) THEN
    RAISE EXCEPTION 'contact not allowed' USING ERRCODE = '42501';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_require_contact(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- The direct (two-person) conversation between two accounts, if any.
CREATE OR REPLACE FUNCTION public.admin_communication_direct_conversation(p_a uuid, p_b uuid)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id
  FROM public.conversations c
  WHERE EXISTS (SELECT 1 FROM public.conversation_participants p WHERE p.conversation_id = c.id AND p.user_id = p_a)
    AND EXISTS (SELECT 1 FROM public.conversation_participants p WHERE p.conversation_id = c.id AND p.user_id = p_b)
    AND (SELECT count(*) FROM public.conversation_participants p WHERE p.conversation_id = c.id) = 2
  ORDER BY c.created_at, c.id
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_direct_conversation(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- ── Contacts: every eligible account except the caller ─────────────────────
-- Exposes only id, display name, username, and role, plus the latest message
-- of the caller's direct conversation with that account.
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
  ORDER BY m.created_at DESC NULLS LAST, 2 NULLS LAST, 3
  LIMIT 1000;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_contacts() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_communication_contacts() TO authenticated;

-- ── Messages with one eligible contact (latest 200, oldest first) ───────────
CREATE OR REPLACE FUNCTION public.admin_communication_messages(p_contact uuid)
RETURNS TABLE (id uuid, sender_id uuid, body text, created_at timestamptz)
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
  SELECT recent.id, recent.sender_id, recent.body, recent.created_at
  FROM (
    SELECT msg.id, msg.sender_id, msg.body, msg.created_at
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

-- ── Send: starts the direct conversation on the first message ───────────────
CREATE OR REPLACE FUNCTION public.admin_communication_send(p_contact uuid, p_body text)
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
  IF v_conversation IS NULL THEN
    INSERT INTO public.conversations (created_by) VALUES (v_caller) RETURNING conversations.id INTO v_conversation;
    INSERT INTO public.conversation_participants (conversation_id, user_id)
    VALUES (v_conversation, v_caller), (v_conversation, p_contact);
  END IF;

  RETURN QUERY
  INSERT INTO public.messages AS msg (conversation_id, sender_id, body)
  VALUES (v_conversation, v_caller, v_body)
  RETURNING msg.id, msg.sender_id, msg.body, msg.created_at;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_send(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_communication_send(uuid, text) TO authenticated;

COMMIT;

-- Rollback (conversations and messages already sent are kept):
--   BEGIN;
--   DROP FUNCTION public.admin_communication_send(uuid, text);
--   DROP FUNCTION public.admin_communication_messages(uuid);
--   DROP FUNCTION public.admin_communication_contacts();
--   DROP FUNCTION public.admin_communication_direct_conversation(uuid, uuid);
--   DROP FUNCTION public.admin_communication_require_contact(uuid, uuid);
--   DROP FUNCTION public.admin_communication_require_caller();
--   DROP FUNCTION public.admin_communication_role_allowed(text);
--   COMMIT;
