"use client";

import { use, useState } from "react";

/** A window (the camera, a fault report, the notes) open on the card of a task just started here (`ActiveTaskAlone`). */
const windowOpen = () => typeof document !== "undefined" && document.querySelector(".active-task-alone dialog[open]") !== null;
const LOOK_MS = 200;

let closing: Promise<void> | null = null;
/** One promise for all who ask, while the window is open. */
function windowClosed(): Promise<void> {
  closing ??= new Promise<void>((resolve) => {
    const timer = window.setInterval(() => {
      if (windowOpen()) return;
      window.clearInterval(timer);
      closing = null;
      resolve();
    }, LOOK_MS);
  });
  return closing;
}

/**
 * The server's page of a task takes the place of the card shown from the moment it started, and everything open on that
 * card went with it: on a slow connection the camera closed by itself and its photos were lost (found 2026-12-30, and
 * again 2027-01-02, when photographing became the first thing done after a start). The page arrives in a transition, so
 * waiting here keeps the card on the screen, working, until its window is closed.
 */
export function useWaitForWindow(): void {
  // Looked at once, when this page is first drawn: its own windows are not waited for.
  const [wait] = useState(() => (windowOpen() ? windowClosed() : null));
  if (wait) use(wait);
}
