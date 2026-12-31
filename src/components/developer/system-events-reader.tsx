"use client";

import { useEffect } from "react";
import { useRouter } from "@/components/offline/router";
import { useLiveUpdates } from "@/components/layout/live-updates";
import { refreshNavBadges } from "@/components/layout/nav-badges";
import { pageReadAt, refreshPage } from "@/components/layout/page-refresh";
import { readSystemEvents } from "@/features/developer/actions";

const REFRESH_MS = 60_000;

/** Keeps the Notifications page current, and marks what it shows as read once it is on the screen. */
export function SystemEventsReader({ through }: Readonly<{ through: string | null }>) {
  const router = useRouter();
  useLiveUpdates(["system"], () => refreshPage(() => router.refresh()), { baseMs: REFRESH_MS, liveMs: 5 * REFRESH_MS, minGapMs: 1_500, freshAt: pageReadAt });
  useEffect(() => {
    if (!through) return;
    // In a tab behind others nothing has been read yet.
    const read = () => {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", read);
      void readSystemEvents(through).then((kept) => { if (kept) refreshNavBadges(); }, () => {});
    };
    document.addEventListener("visibilitychange", read);
    read();
    return () => document.removeEventListener("visibilitychange", read);
  }, [through]);
  return null;
}
