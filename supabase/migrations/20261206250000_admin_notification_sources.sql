-- Admin notifications focus on what needs action.
--
-- Requested by the user on 2026-12-06: Admin notifications should cover
-- critical matters (a ticket left open four days without an update, a new
-- message) instead of field-tracking movement and signal changes, which stay
-- on the live Trips page. Sources, derived when the page loads:
--   new messages     conversations the reader takes part in with messages from
--                    others after the reader's `last_read_at`
--   stalled tickets  open maintenance cards with no card or task update, and
--                    open support tickets with no update, for four days
--   direct           rows addressed to the reader in `notifications`
--
-- 1. `notification_item_reads`: the reader's "read" mark on a derived item.
--    The key includes the item's last activity, so a ticket that stalls again
--    after a later update is a new, unread notification.
-- 2. `admin_communication_mark_read(contact)`: sets the caller's
--    `last_read_at` in their direct conversation with the contact. Called when
--    the conversation is opened or a message is sent, and from the
--    notification; until now `last_read_at` was never set.
--
-- Tables stay server-only (RLS forced, no grants to anon/authenticated).
-- `notification_reads` (20261206230000, read marks of tracking alerts) is no
-- longer used by the app; it is kept, not dropped.
--
-- Safe to re-run. Requires 20261206150000 and 20261205220000.
-- Rollback:
--   DROP FUNCTION public.admin_communication_mark_read(uuid);
--   DROP TABLE public.notification_item_reads;

BEGIN;

CREATE TABLE IF NOT EXISTS public.notification_item_reads (
  user_id   uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  item_key  text        NOT NULL CHECK (char_length(item_key) BETWEEN 3 AND 120),
  read_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, item_key)
);

ALTER TABLE public.notification_item_reads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_item_reads FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_item_reads FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.notification_item_reads TO service_role;

-- Stalled-ticket queries: open tickets ordered by their last update.
CREATE INDEX IF NOT EXISTS maintenance_cards_open_updated_idx ON public.maintenance_cards (updated_at) WHERE status = 'open';
CREATE INDEX IF NOT EXISTS support_tickets_open_updated_idx ON public.support_tickets (updated_at) WHERE status = 'open';
-- New-message queries: a reader's incoming messages by conversation and time.
CREATE INDEX IF NOT EXISTS messages_sender_idx ON public.messages (conversation_id, sender_id, created_at DESC);

-- Marks the caller's direct conversation with p_contact as read now.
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
  UPDATE public.conversation_participants
  SET last_read_at = greatest(coalesce(last_read_at, now()), now())
  WHERE conversation_id = v_conversation AND user_id = v_caller;
END;
$$;
REVOKE ALL ON FUNCTION public.admin_communication_mark_read(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_communication_mark_read(uuid) TO authenticated;

COMMIT;
