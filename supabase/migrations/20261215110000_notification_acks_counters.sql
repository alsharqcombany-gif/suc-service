-- Notification acknowledgements and counter marks (v3 brief §6–§7, user decision 2026-12-15).
--
-- 1. `notification_item_acks`: the reader acknowledged one specific item, by
--    opening it or marking it read on its own. Opening the Notifications page
--    marks every shown item read (counter cleared) but does NOT acknowledge:
--    an urgent item keeps its repeating alarm until it is acknowledged.
--    Keys are feed ids ("d:<delay>:<level>", "n:<notification>", ...), as in
--    `notification_item_reads`.
-- 2. `notification_counter_marks`: "this counter was cleared through <time>".
--    Opening the Notifications or Communications page clears the Messages
--    counter without marking any conversation read: the badge counts only
--    unread incoming messages newer than the mark, and each conversation keeps
--    its own unread state until it is opened.
-- 3. Backfill (insert only, nothing changed or removed): every item already
--    read before this migration is treated as acknowledged, so urgent items
--    read in the past do not start ringing after deployment.
--
-- Tables stay server-only (RLS forced, no grants to anon/authenticated).
-- Additive and safe to re-run. Requires 20261206250000.
-- Rollback (loses acknowledgements and counter marks only):
--   DROP TABLE public.notification_counter_marks;
--   DROP TABLE public.notification_item_acks;

BEGIN;

CREATE TABLE IF NOT EXISTS public.notification_item_acks (
  user_id   uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  item_key  text        NOT NULL CHECK (char_length(item_key) BETWEEN 3 AND 120),
  acked_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, item_key)
);

CREATE TABLE IF NOT EXISTS public.notification_counter_marks (
  user_id     uuid        NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  counter     text        NOT NULL CHECK (counter IN ('messages')),
  cleared_at  timestamptz NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, counter)
);

ALTER TABLE public.notification_item_acks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_item_acks FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_item_acks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.notification_item_acks TO service_role;

ALTER TABLE public.notification_counter_marks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notification_counter_marks FORCE ROW LEVEL SECURITY;
REVOKE ALL ON public.notification_counter_marks FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.notification_counter_marks TO service_role;

-- Backfill: past reads count as acknowledged (insert only).
INSERT INTO public.notification_item_acks (user_id, item_key, acked_at)
SELECT r.user_id, r.item_key, r.read_at FROM public.notification_item_reads r
ON CONFLICT DO NOTHING;

INSERT INTO public.notification_item_acks (user_id, item_key, acked_at)
SELECT n.recipient_id, 'n:' || n.id::text, n.read_at FROM public.notifications n
WHERE n.read_at IS NOT NULL AND n.recipient_id IS NOT NULL
ON CONFLICT DO NOTHING;

COMMIT;

NOTIFY pgrst, 'reload schema';
