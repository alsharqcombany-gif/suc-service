"use client";

import { useEffect } from "react";
import type { CurrentUser } from "@/features/auth/session";
import { tourIsDue } from "@/features/tour/model";
import { isTourRole } from "@/features/tour/steps";
import type { Locale } from "@/i18n/config";
import type { TourMessages } from "@/i18n/messages/tour";
import type { Messages } from "@/i18n/types";
import { enterTourPage, leaveTourPage, useTour, type TourPage } from "./tour-store";

type Props = Readonly<{ user: Pick<CurrentUser, "id" | "name" | "role" | "tour" | "viewedBy">; hasProfile: boolean; locale: Locale; messages: Messages; /** Sent with the page where the tour starts, so it waits for no download. */ words?: TourMessages }>;

/**
 * Put on every page of a Worker, Driver or Maintenance Supervisor: tells the tour which page is there. While it is due
 * and not shown yet, the page is covered, so a first-time user never meets a page nobody has explained.
 */
export function TourSession({ user, hasProfile, locale, messages, words }: Props) {
  const { id, name, role, tour } = user;
  const shown = !user.viewedBy && isTourRole(role) ? role : null;
  const status = tour?.status ?? null;
  const step = tour?.step ?? null;
  const { page, run, failed, open } = useTour();

  useEffect(() => {
    if (!shown) return;
    const here: TourPage = { userId: id, name, role: shown, part: hasProfile ? "app" : "profile", tour: status && { status, step }, locale, messages, words };
    enterTourPage(here);
    return () => leaveTourPage(here);
  }, [shown, id, name, hasProfile, status, step, locale, messages, words]);

  // The details form has the tour's first screen over it instead (`TourOpening`).
  const covered = shown && hasProfile && tourIsDue(tour, true) && !failed && !open && (!page || run);
  return covered ? <div className="tour-cover" aria-hidden="true" /> : null;
}
