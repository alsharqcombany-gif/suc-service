-- Pinned chats (user request 2026-12-22): each person pins conversations to the top of their own list,
-- like the personal archive (20261223100000). Same rules: a group the caller belongs to, or a contact
-- in reach with an existing conversation. Pins are the caller's own; nobody else sees them.
BEGIN;

ALTER TABLE public.conversation_participants ADD COLUMN IF NOT EXISTS pinned_at timestamptz;

CREATE OR REPLACE FUNCTION public.chat_pin_set(p_id uuid, p_pinned boolean)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_conversation uuid;
BEGIN
  IF p_pinned IS NULL OR p_id IS NULL THEN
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
  SET pinned_at = CASE WHEN p_pinned THEN coalesce(p.pinned_at, now()) END
  WHERE p.conversation_id = v_conversation AND p.user_id = v_caller;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_pin_set(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_pin_set(uuid, boolean) TO authenticated;

-- The caller's pinned chats: the other person's id for a direct conversation, the group's id for a group.
CREATE OR REPLACE FUNCTION public.chat_pins()
RETURNS TABLE (chat_id uuid, pinned_at timestamptz)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
BEGIN
  RETURN QUERY
  SELECT CASE WHEN c.kind = 'group' THEN c.id
              ELSE (SELECT o.user_id FROM public.conversation_participants o WHERE o.conversation_id = c.id AND o.user_id <> v_caller LIMIT 1) END,
         p.pinned_at
  FROM public.conversation_participants p
  JOIN public.conversations c ON c.id = p.conversation_id
  WHERE p.user_id = v_caller AND p.pinned_at IS NOT NULL
  ORDER BY p.pinned_at DESC
  LIMIT 200;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_pins() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_pins() TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback:
-- DROP FUNCTION IF EXISTS public.chat_pins(), public.chat_pin_set(uuid, boolean);
-- ALTER TABLE public.conversation_participants DROP COLUMN IF EXISTS pinned_at;
