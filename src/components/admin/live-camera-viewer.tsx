"use client";

import { useEffect, useMemo, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { countPresence, feedStatus, LIVE_CAMERA, liveCameraTopic, parseLiveFrame, type FeedStatus } from "@/features/live-camera/model";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { Card } from "@/components/layout/card";
import { SAUDI_TIME_ZONE } from "@/components/fleet/format";

/**
 * Admin side of the near-live field camera. Joins the supervisor's private
 * Realtime channel while this page is visible and announces itself as a
 * viewer; the supervisor's device sends frames only while a viewer is present.
 * Leaving or hiding the page leaves the channel. Frames are shown, never stored.
 */

/** `roleName`: the traveler's role label (Supervisor, Worker, Driver) for the panel wording. */
type Props = Readonly<{ userId: string; name: string; roleName: string; locale: Locale; messages: Messages }>;

const TONES: Record<FeedStatus, string> = {
  connecting: "tone-neutral",
  live: "tone-success",
  stale: "tone-warning",
  waiting: "tone-neutral",
  offline: "tone-neutral",
  error: "tone-danger",
};

export function LiveCameraViewer({ userId, name, roleName, locale, messages }: Props) {
  const copy = messages.liveCamera;
  const [visible, setVisible] = useState(true);
  const [subscribed, setSubscribed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [publishers, setPublishers] = useState(0);
  const [frame, setFrame] = useState<{ image: string; at: number; receivedAt: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const timeFormat = useMemo(() => new Intl.DateTimeFormat(locale, { timeStyle: "medium", timeZone: SAUDI_TIME_ZONE }), [locale]);

  useEffect(() => {
    const update = () => setVisible(document.visibilityState === "visible");
    update();
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  // Re-evaluates "stale" between frames.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!visible) return;
    const supabase = createSupabaseBrowserClient();
    let channel: RealtimeChannel | null = null;
    let cancelled = false;

    void (async () => {
      await supabase.realtime.setAuth().catch(() => undefined);
      if (cancelled) return;
      channel = supabase.channel(liveCameraTopic(userId), { config: { private: true, presence: { key: `viewer-${crypto.randomUUID()}` } } });
      channel
        .on("broadcast", { event: LIVE_CAMERA.event }, ({ payload }) => {
          const parsed = parseLiveFrame(payload);
          if (!parsed || cancelled) return;
          const next = { ...parsed, receivedAt: Date.now() };
          // Two frames may be on their way at once: an older one never replaces a newer one that just arrived.
          setFrame((shown) => (shown && next.at < shown.at && next.receivedAt - shown.receivedAt < LIVE_CAMERA.sendTimeoutMs ? shown : next));
        })
        .on("presence", { event: "sync" }, () => {
          if (channel && !cancelled) setPublishers(countPresence(channel.presenceState(), "publisher"));
        })
        .subscribe((status) => {
          if (cancelled) return;
          if (status === "SUBSCRIBED") {
            setSubscribed(true);
            setFailed(false);
            void channel?.track({ role: "viewer" });
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
            setSubscribed(false);
            setFailed(true);
          } else if (status === "CLOSED") {
            setSubscribed(false);
          }
        });
    })();

    return () => {
      cancelled = true;
      setSubscribed(false);
      setPublishers(0);
      if (channel) void supabase.removeChannel(channel);
    };
  }, [userId, visible]);

  const status = feedStatus({ subscribed, failed, publishers, lastFrameAt: frame?.receivedAt ?? null, now });
  // Keep the last image only while the device is still connected.
  const image = status === "live" || status === "stale" ? frame?.image ?? null : null;
  const description = status === "offline" ? copy.offlineDescription.replace("{role}", roleName)
    : status === "waiting" ? copy.waitingDescription.replace("{role}", roleName)
      : status === "stale" ? copy.staleDescription
        : status === "error" ? copy.errorDescription
          : null;

  return (
    <Card kind="content" titleId="trip-detail-camera-title" title={copy.title.replace("{role}", roleName)} description={copy.description} actions={<span className={`status ${TONES[status]}`} role="status" aria-live="polite">{copy.statuses[status]}</span>} aria-labelledby="trip-detail-camera-title"><div className={`live-camera-view${image ? " has-image" : ""}`}>
        {image ? (
          // eslint-disable-next-line @next/next/no-img-element -- in-memory data URL from the live channel
          <img src={image} alt={copy.frameAlt.replace("{name}", name)} />
        ) : (
          <div className="live-camera-empty">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h4l2-3h6l2 3h4v13H3z" /><circle cx="12" cy="13" r="4" /></svg>
            {description ? <p>{description}</p> : null}
          </div>
        )}
        {image && frame ? (
          <p className="live-camera-meta">
            <time dateTime={new Date(frame.receivedAt).toISOString()}>{copy.lastFrame.replace("{time}", timeFormat.format(frame.receivedAt))}</time>
            {status === "stale" ? <span> · {copy.staleDescription}</span> : null}
          </p>
        ) : null}
      </div></Card>
  );
}
