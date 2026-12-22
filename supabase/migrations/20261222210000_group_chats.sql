-- Group chats (user decisions 2026-12-22).
--
-- Rules confirmed by the user:
--   * Only Admin creates groups, renames and archives them, and adds or removes other members.
--     The Developer has NO group permission (separate permission set; none approved).
--   * A group belongs to exactly one branch. Its non-Admin members must be accounts of that branch
--     (Supervisor, Worker, Driver, Car Wash), and every pair of them must be allowed to message each
--     other directly (admin_communication_pair_allowed). Follow-up, Applications and Developer have no
--     branch, so they are never members. Admins are not limited by branch.
--   * Any Admin may join any active group, but must join (a visible system line) before reading it.
--   * A member who leaves or is removed loses access to the whole group at once (the row is deleted).
--   * New members see only what was sent from their joining time on.
--   * Membership is re-checked on the server before every read and send (chat_group_sweep): members
--     whose role or branch no longer qualifies are removed with a system line.
--   * Archived groups are read-only and leave the active list; nothing is deleted.
--   * A message is "read" when every current member (who could see it) has read it; no reader list.
--   * Only an Admin member edits or deletes group messages (soft delete, previous text kept in
--     message_revisions). Direct messages are not editable.
--
-- Direct conversations: they used to be recognised only by "exactly two participants". They now
-- carry kind = 'direct', and admin_communication_direct_conversation looks at direct conversations
-- only, so a two-person group can never be mistaken for a direct conversation. Every other direct
-- function goes through that one lookup; their behaviour and permissions are otherwise unchanged.
--
-- Tables stay server-only (no grants, RLS forced): the SECURITY DEFINER functions below are the only
-- way in, and each one checks the caller itself.
--
-- Car Wash: its stored branch_id (one Sakaka branch, kept as an anchor) is the branch used here, so a
-- Car Wash account joins only groups of that branch.
--
-- Requires 20261222180000 (pair rule) and 20261221210000 (live_send). Safe to re-run. Rollback: end of file.

BEGIN;

-- ── 1. Columns and tables ────────────────────────────────────────────────────
ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS kind        text        NOT NULL DEFAULT 'direct',
  ADD COLUMN IF NOT EXISTS archived_at timestamptz,
  ADD COLUMN IF NOT EXISTS archived_by uuid        REFERENCES auth.users (id) ON DELETE SET NULL;

ALTER TABLE public.conversations
  DROP CONSTRAINT IF EXISTS conversations_kind_check,
  DROP CONSTRAINT IF EXISTS conversations_group_shape;
ALTER TABLE public.conversations
  ADD CONSTRAINT conversations_kind_check CHECK (kind IN ('direct', 'group')),
  -- A group has a name (1–80 characters) and a branch; only a group can be archived.
  ADD CONSTRAINT conversations_group_shape CHECK (
    (kind = 'direct' AND archived_at IS NULL AND archived_by IS NULL)
    OR (kind = 'group' AND subject IS NOT NULL AND char_length(btrim(subject)) BETWEEN 1 AND 80 AND branch_id IS NOT NULL)
  );
CREATE INDEX IF NOT EXISTS conversations_group_idx ON public.conversations (branch_id) WHERE kind = 'group';

ALTER TABLE public.conversation_participants
  ADD COLUMN IF NOT EXISTS added_by       uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  -- Role and branch when the member joined (groups): a member whose own role or branch changed is
  -- the one removed when two members no longer fit together.
  ADD COLUMN IF NOT EXISTS role_at_join   text,
  ADD COLUMN IF NOT EXISTS branch_at_join uuid;

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS event        text,
  ADD COLUMN IF NOT EXISTS event_target uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS edited_at    timestamptz,
  ADD COLUMN IF NOT EXISTS edited_by    uuid REFERENCES auth.users (id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS deleted_at   timestamptz,
  ADD COLUMN IF NOT EXISTS deleted_by   uuid REFERENCES auth.users (id) ON DELETE SET NULL;

ALTER TABLE public.messages
  DROP CONSTRAINT IF EXISTS messages_body_check,
  DROP CONSTRAINT IF EXISTS messages_event_check;
ALTER TABLE public.messages
  -- As in 20261217140000, plus: a system line may have no text.
  ADD CONSTRAINT messages_body_check CHECK (
    char_length(body) <= 4000
    AND (char_length(btrim(body)) >= 1 OR attachment_path IS NOT NULL OR event IS NOT NULL)
  ),
  ADD CONSTRAINT messages_event_check CHECK (
    event IS NULL
    OR (event IN ('created', 'joined', 'added', 'removed', 'left', 'auto_removed', 'renamed', 'archived')
        AND attachment_path IS NULL AND reply_to_id IS NULL AND forwarded = false
        AND edited_at IS NULL AND deleted_at IS NULL)
  );

-- Previous text of an edited or deleted group message (audit; nothing is ever lost).
CREATE TABLE IF NOT EXISTS public.message_revisions (
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id  uuid        NOT NULL REFERENCES public.messages (id) ON DELETE CASCADE,
  action      text        NOT NULL CHECK (action IN ('edit', 'delete')),
  body        text        NOT NULL,
  revised_by  uuid        REFERENCES auth.users (id) ON DELETE SET NULL,
  revised_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS message_revisions_message_idx ON public.message_revisions (message_id, revised_at);
ALTER TABLE public.message_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_revisions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.message_revisions FROM PUBLIC, anon, authenticated;

-- ── 2. Direct conversations: direct ones only ───────────────────────────────
CREATE OR REPLACE FUNCTION public.admin_communication_direct_conversation(p_a uuid, p_b uuid)
RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT c.id
  FROM public.conversations c
  WHERE c.kind = 'direct'
    AND EXISTS (SELECT 1 FROM public.conversation_participants p WHERE p.conversation_id = c.id AND p.user_id = p_a)
    AND EXISTS (SELECT 1 FROM public.conversation_participants p WHERE p.conversation_id = c.id AND p.user_id = p_b)
    AND (SELECT count(*) FROM public.conversation_participants p WHERE p.conversation_id = c.id) = 2
  ORDER BY c.created_at, c.id
  LIMIT 1;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_direct_conversation(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- ── 3. Internal helpers (not callable by sessions) ──────────────────────────
-- Whether an account may be in a group of p_branch by its own role and branch.
CREATE OR REPLACE FUNCTION public.chat_group_account_eligible(p_user uuid, p_branch uuid)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT coalesce((
    SELECT u.deleted_at IS NULL AND (
      u.raw_app_meta_data ->> 'role' = 'admin'
      OR (u.raw_app_meta_data ->> 'role' IN ('supervisor', 'worker', 'driver', 'carwash')
          AND p_branch IS NOT NULL AND public.account_branch_id(u.id) = p_branch))
    FROM auth.users u WHERE u.id = p_user
  ), false);
$$;
REVOKE ALL ON FUNCTION public.chat_group_account_eligible(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- Whether two of these accounts may not message each other directly. The accounts must already be
-- eligible for one branch: then the pair rule depends on the two roles only, so one account per role
-- is enough (at most 4 non-Admin roles: 10 checks, whatever the group size). Admins fit everyone.
CREATE OR REPLACE FUNCTION public.chat_group_conflict(p_users uuid[])
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  WITH reps AS (
    SELECT DISTINCT ON (x.role) x.id, x.role
    FROM (SELECT u.id, coalesce(u.raw_app_meta_data ->> 'role', '') AS role FROM auth.users u WHERE u.id = ANY (p_users)) x
    WHERE x.role <> 'admin'
    ORDER BY x.role, x.id
  )
  SELECT EXISTS (
    SELECT 1 FROM reps a JOIN reps b ON a.role <= b.role
    WHERE NOT coalesce(public.admin_communication_pair_allowed(a.id, b.id), false)
  );
$$;
REVOKE ALL ON FUNCTION public.chat_group_conflict(uuid[]) FROM PUBLIC, anon, authenticated;

-- The caller, if an Admin (by the verified token AND the account as stored now). Developer: refused.
CREATE OR REPLACE FUNCTION public.chat_group_require_admin()
RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
BEGIN
  IF (SELECT public.request_app_role()) IS DISTINCT FROM 'admin' OR NOT EXISTS (
    SELECT 1 FROM auth.users u WHERE u.id = v_caller AND u.deleted_at IS NULL AND u.raw_app_meta_data ->> 'role' = 'admin'
  ) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  RETURN v_caller;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_require_admin() FROM PUBLIC, anon, authenticated;

-- Takes a member out of a group and writes the system line.
CREATE OR REPLACE FUNCTION public.chat_group_drop(p_group uuid, p_user uuid, p_actor uuid, p_event text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  DELETE FROM public.conversation_participants p WHERE p.conversation_id = p_group AND p.user_id = p_user;
  IF FOUND THEN
    INSERT INTO public.messages (conversation_id, sender_id, body, event, event_target)
    VALUES (p_group, p_actor, '', p_event, p_user);
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_drop(uuid, uuid, uuid, text) FROM PUBLIC, anon, authenticated;

-- Re-checks every member of a group (called before each read and send):
--   1. members no longer eligible by their own role or branch are removed;
--   2. if two remaining members no longer fit together, members whose role or branch changed since
--      joining are checked last, then later joiners, so the account that changed is the one removed.
-- Returns the group's branch, or NULL when p_group is not a group.
CREATE OR REPLACE FUNCTION public.chat_group_sweep(p_group uuid)
RETURNS uuid
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_branch uuid;
  v_member record;
  v_kept uuid[] := '{}';
BEGIN
  SELECT c.branch_id INTO v_branch FROM public.conversations c WHERE c.id = p_group AND c.kind = 'group';
  IF v_branch IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('chat_group:' || p_group::text, 0));

  FOR v_member IN
    SELECT p.user_id FROM public.conversation_participants p
    WHERE p.conversation_id = p_group AND NOT public.chat_group_account_eligible(p.user_id, v_branch)
  LOOP
    PERFORM public.chat_group_drop(p_group, v_member.user_id, v_member.user_id, 'auto_removed');
  END LOOP;

  IF public.chat_group_conflict(ARRAY(SELECT p.user_id FROM public.conversation_participants p WHERE p.conversation_id = p_group)) THEN
    FOR v_member IN
      SELECT p.user_id
      FROM public.conversation_participants p
      JOIN auth.users u ON u.id = p.user_id
      WHERE p.conversation_id = p_group
      ORDER BY (p.role_at_join IS DISTINCT FROM u.raw_app_meta_data ->> 'role'
                OR p.branch_at_join IS DISTINCT FROM public.account_branch_id(u.id)),
               p.joined_at, p.user_id
    LOOP
      IF public.chat_group_conflict(v_kept || v_member.user_id) THEN
        PERFORM public.chat_group_drop(p_group, v_member.user_id, v_member.user_id, 'auto_removed');
      ELSE
        v_kept := v_kept || v_member.user_id;
      END IF;
    END LOOP;
  END IF;

  -- Members who still fit: their current role and branch become the reference.
  UPDATE public.conversation_participants p
  SET role_at_join = u.raw_app_meta_data ->> 'role', branch_at_join = public.account_branch_id(u.id)
  FROM auth.users u
  WHERE p.conversation_id = p_group AND u.id = p.user_id
    AND (p.role_at_join IS DISTINCT FROM u.raw_app_meta_data ->> 'role' OR p.branch_at_join IS DISTINCT FROM public.account_branch_id(u.id));
  RETURN v_branch;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_sweep(uuid) FROM PUBLIC, anon, authenticated;

-- The caller's joining time after a fresh check of the group, or NULL when the caller is not
-- (or no longer) a member. Does not raise, so removals made by the check are kept.
CREATE OR REPLACE FUNCTION public.chat_group_member_since(p_group uuid, p_caller uuid)
RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_joined timestamptz;
BEGIN
  IF public.chat_group_sweep(p_group) IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT p.joined_at INTO v_joined FROM public.conversation_participants p WHERE p.conversation_id = p_group AND p.user_id = p_caller;
  RETURN v_joined;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_member_since(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- For writes: the caller's joining time, or an error (not a member, archived group, or not Admin when p_admin).
CREATE OR REPLACE FUNCTION public.chat_group_require_writer(p_group uuid, p_caller uuid, p_admin boolean)
RETURNS timestamptz
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_joined timestamptz := public.chat_group_member_since(p_group, p_caller);
BEGIN
  IF v_joined IS NULL THEN
    RAISE EXCEPTION 'not a member' USING ERRCODE = '42501';
  END IF;
  IF p_admin AND NOT EXISTS (
    SELECT 1 FROM auth.users u WHERE u.id = p_caller AND u.raw_app_meta_data ->> 'role' = 'admin'
  ) THEN
    RAISE EXCEPTION 'not allowed' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = p_group AND c.archived_at IS NOT NULL) THEN
    RAISE EXCEPTION 'group archived' USING ERRCODE = '55000';
  END IF;
  RETURN v_joined;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_require_writer(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;

-- Whether every current member who could see a message (joined by then, account not deactivated),
-- other than its sender, has read it.
CREATE OR REPLACE FUNCTION public.chat_group_fully_read(p_group uuid, p_sender uuid, p_at timestamptz)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT NOT EXISTS (
    SELECT 1
    FROM public.conversation_participants p
    JOIN auth.users u ON u.id = p.user_id
    WHERE p.conversation_id = p_group AND p.user_id <> p_sender AND p.joined_at <= p_at
      AND (u.banned_until IS NULL OR u.banned_until <= now())
      AND (p.last_read_at IS NULL OR p.last_read_at < p_at)
  );
$$;
REVOKE ALL ON FUNCTION public.chat_group_fully_read(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;

-- Members to add, checked together: distinct, not the caller, eligible for the branch, and fitting
-- with each other and with p_current. Raises on any problem (nothing is added).
CREATE OR REPLACE FUNCTION public.chat_group_check_new_members(p_branch uuid, p_current uuid[], p_new uuid[])
RETURNS uuid[]
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_new uuid[] := ARRAY(SELECT DISTINCT m FROM unnest(coalesce(p_new, '{}')) m WHERE m IS NOT NULL AND NOT (m = ANY (p_current)));
  v_member uuid;
BEGIN
  IF cardinality(p_current) + cardinality(v_new) > 100 THEN
    RAISE EXCEPTION 'group too large' USING ERRCODE = '23514';
  END IF;
  FOREACH v_member IN ARRAY v_new LOOP
    IF NOT public.chat_group_account_eligible(v_member, p_branch) THEN
      RAISE EXCEPTION 'member not allowed' USING ERRCODE = '42501';
    END IF;
  END LOOP;
  IF public.chat_group_conflict(p_current || v_new) THEN
    RAISE EXCEPTION 'members do not fit together' USING ERRCODE = '42501';
  END IF;
  RETURN v_new;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_check_new_members(uuid, uuid[], uuid[]) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.chat_group_add_rows(p_group uuid, p_members uuid[], p_by uuid)
RETURNS void
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
  INSERT INTO public.conversation_participants (conversation_id, user_id, added_by, role_at_join, branch_at_join)
  SELECT p_group, u.id, p_by, u.raw_app_meta_data ->> 'role', public.account_branch_id(u.id)
  FROM auth.users u WHERE u.id = ANY (p_members)
  ON CONFLICT (conversation_id, user_id) DO NOTHING;
$$;
REVOKE ALL ON FUNCTION public.chat_group_add_rows(uuid, uuid[], uuid) FROM PUBLIC, anon, authenticated;

-- One message as the group functions return it (deleted text and files are never returned).
CREATE OR REPLACE FUNCTION public.chat_group_message_json(p_message public.messages, p_caller uuid, p_joined timestamptz)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'id', p_message.id, 'sender_id', p_message.sender_id, 'created_at', p_message.created_at,
    'body', CASE WHEN p_message.deleted_at IS NULL THEN p_message.body ELSE '' END,
    'attachment_kind', CASE WHEN p_message.deleted_at IS NULL THEN p_message.attachment_kind END,
    'attachment_path', CASE WHEN p_message.deleted_at IS NULL THEN p_message.attachment_path END,
    'forwarded', p_message.forwarded, 'event', p_message.event, 'event_target', p_message.event_target,
    'edited', p_message.edited_at IS NOT NULL, 'deleted', p_message.deleted_at IS NOT NULL,
    'read', p_message.sender_id = p_caller AND p_message.event IS NULL
            AND public.chat_group_fully_read(p_message.conversation_id, p_caller, p_message.created_at),
    'reply_id', q.id, 'reply_sender_id', q.sender_id,
    'reply_body', CASE WHEN q.deleted_at IS NULL THEN left(q.body, 200) ELSE '' END,
    'reply_kind', CASE WHEN q.deleted_at IS NULL THEN q.attachment_kind END)
  FROM (SELECT 1) one
  LEFT JOIN public.messages q
    ON q.id = p_message.reply_to_id AND q.conversation_id = p_message.conversation_id AND q.created_at >= p_joined;
$$;
REVOKE ALL ON FUNCTION public.chat_group_message_json(public.messages, uuid, timestamptz) FROM PUBLIC, anon, authenticated;

-- ── 4. Reading (every member; Admins only once joined) ──────────────────────
-- The caller's groups (p_archived: the archived ones instead), plus for an Admin the active groups it
-- has not joined: name, branch and size only, no message content.
CREATE OR REPLACE FUNCTION public.chat_group_list(p_archived boolean DEFAULT false)
RETURNS TABLE (
  id uuid, name text, branch_id uuid, branch_name text, member_count integer, is_member boolean,
  created_at timestamptz, archived_at timestamptz,
  last_message_at timestamptz, last_message_body text, last_message_kind text, last_message_sender_id uuid,
  last_message_event text, last_message_deleted boolean, unread_count integer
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
         coalesce(unread.total, 0)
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

-- The latest 200 messages the caller may see (from its joining time), oldest first.
-- {"status":"ok","messages":[…]} or {"status":"forbidden"}.
CREATE OR REPLACE FUNCTION public.chat_group_messages(p_group uuid)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_joined timestamptz := public.chat_group_member_since(p_group, v_caller);
  v_messages jsonb;
BEGIN
  IF v_joined IS NULL THEN
    RETURN jsonb_build_object('status', 'forbidden');
  END IF;
  SELECT coalesce(jsonb_agg(public.chat_group_message_json(r.msg, v_caller, v_joined) ORDER BY (r.msg).created_at, (r.msg).id), '[]'::jsonb)
  INTO v_messages
  FROM (
    SELECT msg FROM public.messages msg
    WHERE msg.conversation_id = p_group AND msg.created_at >= v_joined
    ORDER BY msg.created_at DESC, msg.id DESC
    LIMIT 200
  ) r;
  RETURN jsonb_build_object('status', 'ok', 'messages', v_messages);
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_messages(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_messages(uuid) TO authenticated;

-- What is new since p_after (30 s overlap, as for direct), and read_through: the caller's own
-- messages up to that time are read by everyone (fully read is monotonic in time).
CREATE OR REPLACE FUNCTION public.chat_group_thread_since(p_group uuid, p_after timestamptz)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_joined timestamptz := public.chat_group_member_since(p_group, v_caller);
  v_messages jsonb;
  v_read timestamptz;
BEGIN
  IF v_joined IS NULL THEN
    RETURN jsonb_build_object('status', 'forbidden');
  END IF;
  SELECT coalesce(jsonb_agg(public.chat_group_message_json(r.msg, v_caller, v_joined) ORDER BY (r.msg).created_at, (r.msg).id), '[]'::jsonb)
  INTO v_messages
  FROM (
    SELECT msg FROM public.messages msg
    WHERE msg.conversation_id = p_group AND msg.created_at >= v_joined
      AND (msg.created_at > p_after - interval '30 seconds' OR msg.edited_at > p_after - interval '30 seconds'
           OR msg.deleted_at > p_after - interval '30 seconds')
    ORDER BY msg.created_at DESC, msg.id DESC
    LIMIT 200
  ) r;
  SELECT max(own.created_at) INTO v_read
  FROM (
    SELECT msg.created_at FROM public.messages msg
    WHERE msg.conversation_id = p_group AND msg.sender_id = v_caller AND msg.event IS NULL AND msg.created_at >= v_joined
    ORDER BY msg.created_at DESC LIMIT 200
  ) own
  WHERE public.chat_group_fully_read(p_group, v_caller, own.created_at);
  RETURN jsonb_build_object('status', 'ok', 'messages', v_messages, 'read_through', v_read);
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_thread_since(uuid, timestamptz) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_thread_since(uuid, timestamptz) TO authenticated;

-- Current members (members only). Empty when the caller is not a member.
CREATE OR REPLACE FUNCTION public.chat_group_members(p_group uuid)
RETURNS TABLE (id uuid, full_name text, username text, role text, branch_id uuid, joined_at timestamptz, added_by uuid)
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
         u.raw_app_meta_data ->> 'role', public.account_branch_id(u.id), p.joined_at, p.added_by
  FROM public.conversation_participants p JOIN auth.users u ON u.id = p.user_id
  WHERE p.conversation_id = p_group
  ORDER BY p.joined_at, u.id;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_members(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_members(uuid) TO authenticated;

-- Marks the caller's group as read now (only when something from others is unread, as for direct).
CREATE OR REPLACE FUNCTION public.chat_group_mark_read(p_group uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_joined timestamptz := public.chat_group_member_since(p_group, v_caller);
BEGIN
  IF v_joined IS NULL THEN
    RETURN;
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
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_mark_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_mark_read(uuid) TO authenticated;

-- ── 5. Sending (members of an active group) ─────────────────────────────────
CREATE OR REPLACE FUNCTION public.chat_group_check_reply(p_group uuid, p_reply_to uuid, p_joined timestamptz)
RETURNS void
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF p_reply_to IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.messages q
    WHERE q.id = p_reply_to AND q.conversation_id = p_group AND q.created_at >= p_joined AND q.event IS NULL AND q.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'invalid reply' USING ERRCODE = '23514';
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_check_reply(uuid, uuid, timestamptz) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.chat_group_send(p_group uuid, p_body text, p_reply_to uuid DEFAULT NULL, p_forwarded boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_joined timestamptz := public.chat_group_require_writer(p_group, v_caller, false);
  v_body text := btrim(coalesce(p_body, ''));
  v_message public.messages;
BEGIN
  IF char_length(v_body) NOT BETWEEN 1 AND 4000 THEN
    RAISE EXCEPTION 'invalid message' USING ERRCODE = '23514';
  END IF;
  PERFORM public.chat_group_check_reply(p_group, p_reply_to, v_joined);
  INSERT INTO public.messages (conversation_id, sender_id, body, reply_to_id, forwarded)
  VALUES (p_group, v_caller, v_body, p_reply_to, coalesce(p_forwarded, false))
  RETURNING * INTO v_message;
  RETURN public.chat_group_message_json(v_message, v_caller, v_joined);
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_send(uuid, text, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_send(uuid, text, uuid, boolean) TO authenticated;

-- The file is already stored by the server under <caller>/<uuid>.<ext>, as for direct messages.
CREATE OR REPLACE FUNCTION public.chat_group_send_attachment(p_group uuid, p_body text, p_path text, p_reply_to uuid DEFAULT NULL, p_forwarded boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_joined timestamptz := public.chat_group_require_writer(p_group, v_caller, false);
  v_body text := btrim(coalesce(p_body, ''));
  v_type text;
  v_size bigint;
  v_kind text;
  v_message public.messages;
BEGIN
  IF char_length(v_body) > 4000
     OR p_path IS NULL
     OR p_path !~ ('^' || v_caller::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|webm|ogg|m4a|mp3)$') THEN
    RAISE EXCEPTION 'invalid message' USING ERRCODE = '23514';
  END IF;
  SELECT o.metadata ->> 'mimetype', (o.metadata ->> 'size')::bigint INTO v_type, v_size
  FROM storage.objects o WHERE o.bucket_id = 'communication-attachments' AND o.name = p_path;
  v_kind := CASE WHEN v_type LIKE 'image/%' THEN 'image' WHEN v_type LIKE 'audio/%' THEN 'voice' END;
  IF v_kind IS NULL OR v_size IS NULL THEN
    RAISE EXCEPTION 'invalid attachment' USING ERRCODE = '23514';
  END IF;
  PERFORM public.chat_group_check_reply(p_group, p_reply_to, v_joined);
  INSERT INTO public.messages (conversation_id, sender_id, body, attachment_kind, attachment_path, attachment_content_type, attachment_size_bytes, reply_to_id, forwarded)
  VALUES (p_group, v_caller, v_body, v_kind, p_path, v_type, v_size::integer, p_reply_to, coalesce(p_forwarded, false))
  RETURNING * INTO v_message;
  RETURN public.chat_group_message_json(v_message, v_caller, v_joined);
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_send_attachment(uuid, text, text, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_send_attachment(uuid, text, text, uuid, boolean) TO authenticated;

-- ── 6. Membership ───────────────────────────────────────────────────────────
-- Admin only: a new group of one branch, with the caller as its first member.
CREATE OR REPLACE FUNCTION public.chat_group_create(p_name text, p_branch uuid, p_members uuid[])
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
  IF NOT EXISTS (SELECT 1 FROM public.branches b WHERE b.id = p_branch AND b.status <> 'inactive') THEN
    RAISE EXCEPTION 'invalid branch' USING ERRCODE = '23514';
  END IF;
  v_members := public.chat_group_check_new_members(p_branch, ARRAY[v_caller], p_members);
  IF cardinality(v_members) = 0 THEN
    RAISE EXCEPTION 'no members' USING ERRCODE = '23514';
  END IF;
  INSERT INTO public.conversations (kind, subject, branch_id, created_by)
  VALUES ('group', v_name, p_branch, v_caller) RETURNING id INTO v_group;
  PERFORM public.chat_group_add_rows(v_group, ARRAY[v_caller] || v_members, v_caller);
  INSERT INTO public.messages (conversation_id, sender_id, body, event) VALUES (v_group, v_caller, v_name, 'created');
  RETURN v_group;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_create(text, uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_create(text, uuid, uuid[]) TO authenticated;

-- Admin only: join an active group (visible system line). No history before now.
CREATE OR REPLACE FUNCTION public.chat_group_join(p_group uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.chat_group_require_admin();
  v_branch uuid := public.chat_group_sweep(p_group);
BEGIN
  IF v_branch IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = p_group AND c.archived_at IS NOT NULL) THEN
    RAISE EXCEPTION 'group archived' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT 1 FROM public.conversation_participants p WHERE p.conversation_id = p_group AND p.user_id = v_caller) THEN
    RETURN;
  END IF;
  PERFORM public.chat_group_check_new_members(v_branch,
    ARRAY(SELECT p.user_id FROM public.conversation_participants p WHERE p.conversation_id = p_group), ARRAY[v_caller]);
  PERFORM public.chat_group_add_rows(p_group, ARRAY[v_caller], v_caller);
  INSERT INTO public.messages (conversation_id, sender_id, body, event, event_target) VALUES (p_group, v_caller, '', 'joined', v_caller);
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_join(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_join(uuid) TO authenticated;

-- Admin member only: add members (each must fit the branch and everyone already in).
CREATE OR REPLACE FUNCTION public.chat_group_add_members(p_group uuid, p_members uuid[])
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.chat_group_require_admin();
  v_branch uuid;
  v_new uuid[];
  v_member uuid;
BEGIN
  PERFORM public.chat_group_require_writer(p_group, v_caller, true);
  SELECT c.branch_id INTO v_branch FROM public.conversations c WHERE c.id = p_group;
  v_new := public.chat_group_check_new_members(v_branch,
    ARRAY(SELECT p.user_id FROM public.conversation_participants p WHERE p.conversation_id = p_group), p_members);
  PERFORM public.chat_group_add_rows(p_group, v_new, v_caller);
  FOREACH v_member IN ARRAY v_new LOOP
    INSERT INTO public.messages (conversation_id, sender_id, body, event, event_target) VALUES (p_group, v_caller, '', 'added', v_member);
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_add_members(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_add_members(uuid, uuid[]) TO authenticated;

-- Admin member only: remove another member (its access ends at once, history included).
CREATE OR REPLACE FUNCTION public.chat_group_remove_member(p_group uuid, p_member uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.chat_group_require_admin();
BEGIN
  PERFORM public.chat_group_require_writer(p_group, v_caller, true);
  IF p_member IS NULL OR p_member = v_caller THEN
    RAISE EXCEPTION 'invalid member' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.conversation_participants p WHERE p.conversation_id = p_group AND p.user_id = p_member) THEN
    RETURN;
  END IF;
  PERFORM public.chat_group_drop(p_group, p_member, v_caller, 'removed');
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_remove_member(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_remove_member(uuid, uuid) TO authenticated;

-- Any member: leave (also an archived group). Access ends at once.
CREATE OR REPLACE FUNCTION public.chat_group_leave(p_group uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
BEGIN
  IF public.chat_group_member_since(p_group, v_caller) IS NULL THEN
    RETURN;
  END IF;
  PERFORM public.chat_group_drop(p_group, v_caller, v_caller, 'left');
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_leave(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_leave(uuid) TO authenticated;

-- Admin member only.
CREATE OR REPLACE FUNCTION public.chat_group_rename(p_group uuid, p_name text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.chat_group_require_admin();
  v_name text := btrim(coalesce(p_name, ''));
BEGIN
  PERFORM public.chat_group_require_writer(p_group, v_caller, true);
  IF char_length(v_name) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION 'invalid name' USING ERRCODE = '23514';
  END IF;
  UPDATE public.conversations c SET subject = v_name WHERE c.id = p_group AND c.subject IS DISTINCT FROM v_name;
  IF FOUND THEN
    INSERT INTO public.messages (conversation_id, sender_id, body, event) VALUES (p_group, v_caller, v_name, 'renamed');
  END IF;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_rename(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_rename(uuid, text) TO authenticated;

-- Admin member only: read-only from now on; messages and records are kept.
CREATE OR REPLACE FUNCTION public.chat_group_archive(p_group uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.chat_group_require_admin();
BEGIN
  PERFORM public.chat_group_require_writer(p_group, v_caller, true);
  INSERT INTO public.messages (conversation_id, sender_id, body, event) VALUES (p_group, v_caller, '', 'archived');
  UPDATE public.conversations c SET archived_at = now(), archived_by = v_caller WHERE c.id = p_group;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_archive(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_archive(uuid) TO authenticated;

-- Admin only: accounts that could be added. p_group NULL = a new group of p_branch; otherwise the
-- caller must be a member of p_group (its branch is used). p_selected: accounts already picked in
-- the form, so the list only offers accounts that fit with them too.
CREATE OR REPLACE FUNCTION public.chat_group_candidates(p_branch uuid, p_group uuid DEFAULT NULL, p_selected uuid[] DEFAULT '{}')
RETURNS TABLE (id uuid, full_name text, username text, role text)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
#variable_conflict use_column
DECLARE
  v_caller uuid := public.chat_group_require_admin();
  v_branch uuid := p_branch;
  v_base uuid[] := ARRAY[v_caller];
  v_roles text[] := '{}';
  v_rep record;
BEGIN
  IF p_group IS NOT NULL THEN
    PERFORM public.chat_group_require_writer(p_group, v_caller, true);
    SELECT c.branch_id INTO v_branch FROM public.conversations c WHERE c.id = p_group;
    v_base := ARRAY(SELECT p.user_id FROM public.conversation_participants p WHERE p.conversation_id = p_group);
  END IF;
  IF v_branch IS NULL THEN
    RETURN;
  END IF;
  v_base := v_base || ARRAY(SELECT s FROM unnest(coalesce(p_selected, '{}')) s WHERE public.chat_group_account_eligible(s, v_branch));
  -- One account per role decides for the whole role (same branch).
  FOR v_rep IN
    SELECT DISTINCT ON (u.raw_app_meta_data ->> 'role') u.id, u.raw_app_meta_data ->> 'role' AS role
    FROM auth.users u
    WHERE public.chat_group_account_eligible(u.id, v_branch)
    ORDER BY u.raw_app_meta_data ->> 'role', u.id
  LOOP
    IF NOT public.chat_group_conflict(v_base || v_rep.id) THEN
      v_roles := v_roles || v_rep.role;
    END IF;
  END LOOP;
  RETURN QUERY
  SELECT u.id, public.account_display_name(u.raw_app_meta_data, u.raw_user_meta_data), nullif(u.raw_app_meta_data ->> 'username', ''),
         u.raw_app_meta_data ->> 'role'
  FROM auth.users u
  WHERE (u.raw_app_meta_data ->> 'role') = ANY (v_roles)
    AND NOT (u.id = ANY (v_base))
    AND (u.banned_until IS NULL OR u.banned_until <= now())
    AND public.chat_group_account_eligible(u.id, v_branch)
  ORDER BY 2 NULLS LAST, 3
  LIMIT 1000;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_candidates(uuid, uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_candidates(uuid, uuid, uuid[]) TO authenticated;

-- ── 7. Editing and deleting group messages (Admin members only) ─────────────
CREATE OR REPLACE FUNCTION public.chat_group_edit_message(p_message uuid, p_body text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.chat_group_require_admin();
  v_body text := btrim(coalesce(p_body, ''));
  v_old public.messages;
BEGIN
  SELECT m.* INTO v_old FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id AND c.kind = 'group'
  WHERE m.id = p_message;
  IF v_old.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_old.created_at < public.chat_group_require_writer(v_old.conversation_id, v_caller, true) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_old.event IS NOT NULL OR v_old.deleted_at IS NOT NULL OR char_length(v_body) > 4000
     OR (char_length(v_body) = 0 AND v_old.attachment_path IS NULL) THEN
    RAISE EXCEPTION 'invalid message' USING ERRCODE = '23514';
  END IF;
  IF v_body = v_old.body THEN
    RETURN;
  END IF;
  INSERT INTO public.message_revisions (message_id, action, body, revised_by) VALUES (v_old.id, 'edit', v_old.body, v_caller);
  UPDATE public.messages m SET body = v_body, edited_at = now(), edited_by = v_caller WHERE m.id = v_old.id;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_edit_message(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_edit_message(uuid, text) TO authenticated;

-- Soft delete: hidden from every reader, kept in the database (with the file) for the record.
CREATE OR REPLACE FUNCTION public.chat_group_delete_message(p_message uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.chat_group_require_admin();
  v_old public.messages;
BEGIN
  SELECT m.* INTO v_old FROM public.messages m JOIN public.conversations c ON c.id = m.conversation_id AND c.kind = 'group'
  WHERE m.id = p_message;
  IF v_old.id IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_old.created_at < public.chat_group_require_writer(v_old.conversation_id, v_caller, true) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_old.event IS NOT NULL THEN
    RAISE EXCEPTION 'invalid message' USING ERRCODE = '23514';
  END IF;
  IF v_old.deleted_at IS NOT NULL THEN
    RETURN;
  END IF;
  INSERT INTO public.message_revisions (message_id, action, body, revised_by) VALUES (v_old.id, 'delete', v_old.body, v_caller);
  UPDATE public.messages m SET deleted_at = now(), deleted_by = v_caller WHERE m.id = v_old.id;
END;
$$;
REVOKE ALL ON FUNCTION public.chat_group_delete_message(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.chat_group_delete_message(uuid) TO authenticated;

-- ── 8. Live updates ─────────────────────────────────────────────────────────
-- Direct conversations: unchanged (event 'new' / 'read' with `with`). Groups: every current member,
-- with `group` instead of `with` (today's page then simply reads its lists again):
--   'new' (by, message), 'changed' (an edit or delete: message), 'read' (by, at).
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
    IF v_kind IS DISTINCT FROM 'group' THEN
      RETURN NULL;
    END IF;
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

-- Group membership: the member who came or went, and everyone still in ('members', group).
CREATE OR REPLACE FUNCTION public.live_signal_group_membership()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_group uuid;
  v_changed uuid;
  v_person uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_group := OLD.conversation_id; v_changed := OLD.user_id;
  ELSE
    v_group := NEW.conversation_id; v_changed := NEW.user_id;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.conversations c WHERE c.id = v_group AND c.kind = 'group') THEN
    RETURN NULL;
  END IF;
  FOR v_person IN
    SELECT p.user_id FROM public.conversation_participants p WHERE p.conversation_id = v_group
    UNION SELECT v_changed
  LOOP
    PERFORM public.live_send('live:user:' || v_person::text, 'messages', 'members:' || v_group::text,
      jsonb_build_object('event', 'members', 'group', v_group));
  END LOOP;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'live signal failed: %', SQLSTATE;
  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.live_signal_group_membership() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE TRIGGER live_signal_change AFTER UPDATE OF body, deleted_at ON public.messages
  FOR EACH ROW WHEN (OLD.body IS DISTINCT FROM NEW.body OR OLD.deleted_at IS DISTINCT FROM NEW.deleted_at)
  EXECUTE FUNCTION public.live_signal_conversation();
CREATE OR REPLACE TRIGGER live_signal_membership AFTER INSERT OR DELETE ON public.conversation_participants
  FOR EACH ROW EXECUTE FUNCTION public.live_signal_group_membership();

NOTIFY pgrst, 'reload schema';

COMMIT;

-- Rollback (no group may exist, or they are dropped with their messages first):
--   BEGIN;
--   DELETE FROM public.conversations WHERE kind = 'group';   -- cascades to members and messages
--   DROP TRIGGER live_signal_change ON public.messages;
--   DROP TRIGGER live_signal_membership ON public.conversation_participants;
--   DROP FUNCTION public.live_signal_group_membership();
--   -- re-create live_signal_conversation from 20261221210000 and
--   -- admin_communication_direct_conversation from 20261206090000
--   DROP FUNCTION public.chat_group_list(boolean), public.chat_group_messages(uuid), public.chat_group_thread_since(uuid, timestamptz),
--     public.chat_group_members(uuid), public.chat_group_mark_read(uuid), public.chat_group_send(uuid, text, uuid, boolean),
--     public.chat_group_send_attachment(uuid, text, text, uuid, boolean), public.chat_group_create(text, uuid, uuid[]),
--     public.chat_group_join(uuid), public.chat_group_add_members(uuid, uuid[]), public.chat_group_remove_member(uuid, uuid),
--     public.chat_group_leave(uuid), public.chat_group_rename(uuid, text), public.chat_group_archive(uuid),
--     public.chat_group_candidates(uuid, uuid, uuid[]), public.chat_group_edit_message(uuid, text),
--     public.chat_group_delete_message(uuid), public.chat_group_check_reply(uuid, uuid, timestamptz),
--     public.chat_group_message_json(public.messages, uuid, timestamptz), public.chat_group_add_rows(uuid, uuid[], uuid),
--     public.chat_group_check_new_members(uuid, uuid[], uuid[]), public.chat_group_fully_read(uuid, uuid, timestamptz),
--     public.chat_group_require_writer(uuid, uuid, boolean), public.chat_group_member_since(uuid, uuid),
--     public.chat_group_sweep(uuid), public.chat_group_drop(uuid, uuid, uuid, text), public.chat_group_require_admin(),
--     public.chat_group_conflict(uuid[]), public.chat_group_account_eligible(uuid, uuid);
--   DROP TABLE public.message_revisions;
--   ALTER TABLE public.messages DROP CONSTRAINT messages_event_check, DROP CONSTRAINT messages_body_check,
--     ADD CONSTRAINT messages_body_check CHECK (char_length(body) <= 4000 AND (char_length(btrim(body)) >= 1 OR attachment_path IS NOT NULL)),
--     DROP COLUMN event, DROP COLUMN event_target, DROP COLUMN edited_at, DROP COLUMN edited_by, DROP COLUMN deleted_at, DROP COLUMN deleted_by;
--   ALTER TABLE public.conversation_participants DROP COLUMN added_by, DROP COLUMN role_at_join, DROP COLUMN branch_at_join;
--   ALTER TABLE public.conversations DROP CONSTRAINT conversations_group_shape, DROP CONSTRAINT conversations_kind_check,
--     DROP COLUMN kind, DROP COLUMN archived_at, DROP COLUMN archived_by;
--   COMMIT;
