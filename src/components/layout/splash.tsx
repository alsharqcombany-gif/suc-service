"use client";

import { useEffect } from "react";

/**
 * The one splash screen (user request 2026-12-26), the same in every browser and in the installed app: the icon on
 * the app bar's navy, as Android paints the installed app before the page exists (src/app/manifest.ts).
 *
 * Shown once per launch, i.e. the first page of a tab or of the installed app: not on a refresh, not between pages,
 * and not in a tab opened from one of our own pages. The script runs before anything is painted, so it neither
 * appears late nor covers a page that was already readable. It ends when the page can be used; if the scripts never
 * arrive, the style sheet ends it by itself (`.app-splash` in globals.css), so it can never get stuck.
 */
const START = `try{var k="suc-launched",s=sessionStorage;if(!s.getItem(k)){s.setItem(k,"1");if(document.referrer.indexOf(location.origin+"/")!==0)document.documentElement.setAttribute("data-splash","on")}}catch(e){}`;

export function Splash() {
  useEffect(() => {
    const root = document.documentElement;
    if (!root.dataset.splash) return;
    root.dataset.splash = "leaving";
    const timer = window.setTimeout(() => root.removeAttribute("data-splash"), 300);
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <>
      {/* Only the server's copy runs. Where React makes the page in the browser it is plain data, so React does not warn about it. */}
      <script type={typeof window === "undefined" ? "text/javascript" : "text/plain"} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: START }} />
      <div className="app-splash" aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element -- a 5 KB copy of the app icon (public/icons/icon-512.png), first to load on a slow network */}
        <img src="/icons/splash.webp" alt="" width={252} height={252} fetchPriority="high" />
      </div>
    </>
  );
}
