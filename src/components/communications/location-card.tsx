"use client";

import { useEffect, useState } from "react";
import { mapTiles, type MapPoint, type SharedLocation } from "@/features/communications/text";
import type { Messages } from "@/i18n/types";
import { PinIcon } from "./chat-icons";

const ZOOM = 15;
const WIDTH = 300;
const HEIGHT = 160;
/** The server gives up after 5 seconds; a form waiting for the place never waits much longer. */
const LOOKUP_TIMEOUT_MS = 15_000;

type Place = Readonly<{ point: MapPoint | null; name: string | null }>;

/** Short links found, or being looked up, in this tab (one request per link, however often the thread is drawn). */
const lookups = new Map<string, Promise<Place | null>>();

/** The place behind a short map link; null when it cannot be found. */
export function lookUp(url: string): Promise<Place | null> {
  let lookup = lookups.get(url);
  if (!lookup) {
    lookup = fetch(`/api/communications/map-link?url=${encodeURIComponent(url)}`, { credentials: "same-origin", signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) })
      .then((response) => (response.ok ? (response.json() as Promise<Place>) : null))
      .catch(() => null)
      .then((place) => {
        // Not found, perhaps only this time: the next drawing asks again.
        if (!place?.point) lookups.delete(url);
        return place;
      });
    lookups.set(url, lookup);
  }
  return lookup;
}

/** A shared location: a small map with a pin, and the place's name. Opens in the map application. */
export function LocationCard({ location, copy, attribution }: Readonly<{ location: SharedLocation; copy: Messages["communicationsPage"]; attribution: string }>) {
  const [found, setFound] = useState<Place | null>(null);
  const known = location.point !== null;
  useEffect(() => {
    if (known) return;
    let active = true;
    void lookUp(location.url).then((place) => { if (active) setFound(place); });
    return () => { active = false; };
  }, [known, location.url]);

  const point = location.point ?? found?.point ?? null;
  const name = location.name ?? found?.name ?? copy.locationLabel;
  return (
    <a className="chat-location" href={location.url} target="_blank" rel="noopener noreferrer" aria-label={`${name} · ${copy.openInMaps}`}>
      {point ? (
        <span className="chat-location-map" aria-hidden="true">
          {mapTiles(point, ZOOM, WIDTH, HEIGHT).map((tile) => (
            // eslint-disable-next-line @next/next/no-img-element -- map tile
            <img key={tile.key} src={tile.url} alt="" width={256} height={256} loading="lazy" decoding="async" draggable={false} style={{ left: `calc(50% + ${tile.left}px)`, top: `calc(50% + ${tile.top}px)` }} />
          ))}
          <span className="gps-map-pin tone-danger chat-location-pin"><span /></span>
          <small>{attribution}</small>
        </span>
      ) : null}
      <span className="chat-location-label">
        <PinIcon />
        <span><strong dir="auto">{name}</strong><small>{copy.openInMaps}</small></span>
      </span>
    </a>
  );
}
