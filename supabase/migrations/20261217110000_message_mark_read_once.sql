-- Reading a conversation writes only when something in it is unread (2026-12-17).
--
-- The open conversation is reloaded every few seconds while it is visible, and each load marks it
-- read. Before, every load moved `last_read_at` to now, an UPDATE each time with nothing new to
-- read. Now the row is updated only when the contact sent a message after the reader's last read
-- (or the reader never read the conversation): the same result, without duplicate writes.
-- Same signature, checks and grants as before (20261206250000_admin_notification_sources.sql).
--
-- Changes only this one function's body. No table, column, index, policy, grant or data changes;
-- compatible with the app before and after this release.
--
-- Backup first (docs/operations/BACKUP-AND-RECOVERY.md, "Failed migration"):
--   node scripts/backup/export-data.mjs   (or a dashboard backup on Pro)
--
-- Rollback (restores the previous body exactly; run as one statement):
--   CREATE OR REPLACE FUNCTION public.admin_communication_mark_read(p_contact uuid)
--   RETURNS void
--   LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
--   DECLARE
--     v_caller uuid := public.admin_communication_require_caller();
--     v_conversation uuid;
--   BEGIN
--     PERFORM public.admin_communication_require_contact(v_caller, p_contact);
--     v_conversation := public.admin_communication_direct_conversation(v_caller, p_contact);
--     IF v_conversation IS NULL THEN
--       RETURN;
--     END IF;
--     UPDATE public.conversation_participants
--     SET last_read_at = greatest(coalesce(last_read_at, now()), now())
--     WHERE conversation_id = v_conversation AND user_id = v_caller;
--   END;
--   $$;

BEGIN;

CREATE OR REPLACE FUNCTION public.admin_communication_mark_read(p_contact uuid)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_caller uuid := public.admin_communication_require_caller();
  v_conversation uuid;
BEGIN
  PERFORM public.admin_communication_require_contact(v_caller, p_contact);
  v_conversation := public.admin_communication_direct_conversation(v_caller, p_contact);
  IF v_conversation IS NULL THEN
    RETURN;
  END IF;
  -- Uses messages_sender_idx (conversation_id, sender_id, created_at DESC).
  UPDATE public.conversation_participants AS participant
  SET last_read_at = greatest(coalesce(participant.last_read_at, now()), now())
  WHERE participant.conversation_id = v_conversation
    AND participant.user_id = v_caller
    AND EXISTS (
      SELECT 1 FROM public.messages AS message
      WHERE message.conversation_id = v_conversation
        AND message.sender_id <> v_caller
        AND (participant.last_read_at IS NULL OR message.created_at > participant.last_read_at)
    );
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_mark_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_communication_mark_read(uuid) TO authenticated;

COMMIT;
