"use client";

import { useState } from "react";

/**
 * A person's avatar: their profile picture over their initials, so the initials
 * show while it loads, when it fails, and when there is none. Decorative: the
 * name is always beside it.
 */
export function Avatar({ url, fallback, className = "avatar" }: Readonly<{ url: string | null | undefined; fallback: string; className?: string }>) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const shown = url && url !== failedUrl ? url : null;
  return (
    <span className={shown ? `${className} has-picture` : className} aria-hidden="true">
      {fallback}
      {shown ? (
        // eslint-disable-next-line @next/next/no-img-element -- private, already avatar-sized
        <img
          key={shown}
          // A server-rendered picture may have failed before React could listen for it.
          ref={(image) => { if (image?.complete && image.naturalWidth === 0) setFailedUrl(shown); }}
          src={shown}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setFailedUrl(shown)}
        />
      ) : null}
    </span>
  );
}
