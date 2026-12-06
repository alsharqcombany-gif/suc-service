-- Near-live field camera from a Maintenance Supervisor to Admin.
--
-- Requested by the user on 2026-12-06: the "supervisor field photos" panel on
-- the Admin trip detail page must show a live feed from the supervisor's
-- camera. User choices: near-live frames (a compressed JPEG every few
-- seconds, not video) sent over Supabase Realtime, streamed whenever the
-- supervisor has an active trip and the page is open. Frames are never
-- stored: Realtime Broadcast only relays them.
--
-- Authorization uses Realtime private channels (RLS on realtime.messages).
-- Topic: `live-camera:<supervisor user id>`.
--   * Publish frames (broadcast INSERT): only that user, with the role
--     supervisor (or developer), and only while they have an open trip.
--   * Watch (broadcast SELECT) and announce a viewer (presence): Admin and
--     Developer, on any live-camera topic.
--   * The publisher may also read its own topic and use presence there, to
--     know whether anyone is watching.
-- Realtime checks these policies when a channel is joined (and again when
-- the token is refreshed), so a publisher whose trip ends keeps its open
-- channel until then; the app closes the channel when the trip ends.
--
-- Nothing else in the app uses Realtime, so these are the only policies on
-- realtime.messages. Recommended (dashboard, not SQL): Realtime settings →
-- disable "Allow public access" so only private channels can be used.
--
-- Safe to re-run. Requires 20261205230000 (request_app_role) and
-- 20261206130000 (trips).
-- Rollback:
--   DROP POLICY IF EXISTS live_camera_receive ON realtime.messages;
--   DROP POLICY IF EXISTS live_camera_send ON realtime.messages;
--   DROP FUNCTION IF EXISTS public.live_camera_can_publish(text);
--   DROP FUNCTION IF EXISTS public.live_camera_can_view(text);

BEGIN;

-- True when the caller may send frames on this topic: their own topic, an
-- allowed role, and an open trip. SECURITY DEFINER because trips is server-only.
CREATE OR REPLACE FUNCTION public.live_camera_can_publish(p_topic text)
RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL
    AND p_topic = 'live-camera:' || auth.uid()::text
    AND (SELECT public.request_app_role()) IN ('supervisor', 'developer')
    AND EXISTS (
      SELECT 1 FROM public.trips t
      WHERE t.driver_id = auth.uid() AND t.ended_at IS NULL
    );
$$;
REVOKE ALL ON FUNCTION public.live_camera_can_publish(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.live_camera_can_publish(text) TO authenticated;

-- True when the caller may watch this live-camera topic (Admin, Developer).
CREATE OR REPLACE FUNCTION public.live_camera_can_view(p_topic text)
RETURNS boolean
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT auth.uid() IS NOT NULL
    AND p_topic ~ '^live-camera:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    AND (SELECT public.request_app_role()) IN ('admin', 'developer');
$$;
REVOKE ALL ON FUNCTION public.live_camera_can_view(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.live_camera_can_view(text) TO authenticated;

DROP POLICY IF EXISTS live_camera_receive ON realtime.messages;
CREATE POLICY live_camera_receive ON realtime.messages
  FOR SELECT TO authenticated
  USING (
    realtime.messages.extension IN ('broadcast', 'presence')
    AND (
      (SELECT public.live_camera_can_view((SELECT realtime.topic())))
      OR (SELECT public.live_camera_can_publish((SELECT realtime.topic())))
    )
  );

DROP POLICY IF EXISTS live_camera_send ON realtime.messages;
CREATE POLICY live_camera_send ON realtime.messages
  FOR INSERT TO authenticated
  WITH CHECK (
    (
      realtime.messages.extension = 'broadcast'
      AND (SELECT public.live_camera_can_publish((SELECT realtime.topic())))
    )
    OR (
      realtime.messages.extension = 'presence'
      AND (
        (SELECT public.live_camera_can_view((SELECT realtime.topic())))
        OR (SELECT public.live_camera_can_publish((SELECT realtime.topic())))
      )
    )
  );

COMMIT;
