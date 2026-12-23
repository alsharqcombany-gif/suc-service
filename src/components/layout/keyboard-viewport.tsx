"use client";

import { useEffect } from "react";

/** Smaller differences are browser bars moving, not a keyboard. */
const KEYBOARD_MIN_PX = 120;

/**
 * The on-screen keyboard on iPhone covers the page without resizing it, so `100dvh` still counts the hidden part.
 * While it is open, <html> has `suc-keyboard-open` and two lengths that chat and dialogs use (responsive.css):
 * `--suc-visible-height` (what is left above the keyboard) and `--suc-keyboard-inset` (what is covered at the bottom).
 * Android resizes the page itself (`interactiveWidget` in app/layout.tsx), so nothing is set there.
 */
export function KeyboardViewport() {
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    let frame = 0;

    const clear = () => {
      root.classList.remove("suc-keyboard-open");
      root.style.removeProperty("--suc-visible-height");
      root.style.removeProperty("--suc-keyboard-inset");
    };
    const update = () => {
      // A page the user zoomed also has a small visual viewport; that is not a keyboard.
      if (viewport.scale > 1.05 || root.clientHeight - viewport.height < KEYBOARD_MIN_PX) return clear();
      const opening = !root.classList.contains("suc-keyboard-open");
      root.classList.add("suc-keyboard-open");
      root.style.setProperty("--suc-visible-height", `${Math.round(viewport.height)}px`);
      root.style.setProperty("--suc-keyboard-inset", `${Math.max(0, Math.round(root.clientHeight - viewport.height - viewport.offsetTop))}px`);
      // iPhone moved the page up to show the field; on phones the conversation now fits above the keyboard, so move it
      // back. Tablets keep the full-height two-panel chat, and the browser's own move.
      if (opening && window.matchMedia("(max-width: 760px)").matches && document.activeElement?.closest(".chat-layout")) window.scrollTo(0, 0);
      // Dialogs moved without a window resize: open drop-down lists follow their box again.
      window.dispatchEvent(new Event("resize"));
    };
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };

    viewport.addEventListener("resize", schedule);
    viewport.addEventListener("scroll", schedule);
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener("resize", schedule);
      viewport.removeEventListener("scroll", schedule);
      clear();
    };
  }, []);

  return null;
}
