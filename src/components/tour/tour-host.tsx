"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import type { TourView as View } from "./tour-view";
import { giveUpTour, useTour, type TourPage, type TourRun } from "./tour-store";

const loadView = () => import("./tour-view").then((module) => module.TourView);
const Nothing = () => null;

/** Loaded with its words only when a tour runs: every other visit pays nothing for it. On a weak network it is tried
 * once more; without it the pages stay usable, and the next visit tries again. */
const LoadedView = dynamic(() => loadView().catch(() => new Promise((again) => window.setTimeout(again, 2_000)).then(loadView)).catch(() => { giveUpTour(); return Nothing; }), { ssr: false });

/** The first-time details page is opened for the tour, so it brings the view with its own code (`tour-opening.tsx`). */
let broughtView: typeof View | null = null;
export function bringTourView(view: typeof View) {
  broughtView = view;
}

/** Chosen when the tour starts, so a running one never begins again in the other view. */
function ChosenView(props: Readonly<{ run: TourRun; page: TourPage | null }>) {
  const [Chosen] = useState(() => broughtView ?? LoadedView);
  return <Chosen {...props} />;
}

/** One for the whole application, in the locale layout, so it stays while the pages under it change. */
export function TourHost() {
  const { page, run, failed } = useTour();
  return run && !failed ? <ChosenView run={run} page={page} /> : null;
}
