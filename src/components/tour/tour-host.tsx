"use client";

import dynamic from "next/dynamic";
import { giveUpTour, useTour } from "./tour-store";

const loadView = () => import("./tour-view").then((module) => module.TourView);
const Nothing = () => null;

/** Loaded with its words only when a tour runs: every other visit pays nothing for it. On a weak network it is tried
 * once more; without it the pages stay usable, and the next visit tries again. */
const TourView = dynamic(() => loadView().catch(() => new Promise((again) => window.setTimeout(again, 2_000)).then(loadView)).catch(() => { giveUpTour(); return Nothing; }), { ssr: false });

/** One for the whole application, in the locale layout, so it stays while the pages under it change. */
export function TourHost() {
  const { page, run, failed } = useTour();
  return run && !failed ? <TourView run={run} page={page} /> : null;
}
