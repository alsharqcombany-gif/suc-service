"use client";

import "leaflet/dist/leaflet.css";
import { useCallback, useEffect, useRef } from "react";
import type * as Leaflet from "leaflet";
import type { LivePerson, ZoneRecord } from "@/features/tracking/server";
import { removeMap } from "@/features/tracking/remove-map";
import { useContentText } from "@/components/i18n/content-text";

/**
 * Interactive Admin Trips map (Leaflet + OpenStreetMap tiles): pan, zoom,
 * supervisor markers, planned trip lines (start → destination), and
 * geofence circles. Leaflet needs `window`, so it is imported in an effect.
 * Labels are set as text (never HTML) because names are user-supplied.
 */

type Props = Readonly<{
  people: readonly LivePerson[];
  zones: readonly ZoneRecord[];
  selectedId: string | null;
  /** Changes on every selection (also of the same card again), so the map shows it each time. */
  focusKey: number;
  onSelect: (userId: string) => void;
  label: string;
  fitAllLabel: string;
  attribution: string;
  describe: (person: LivePerson) => string;
  tone: (person: LivePerson) => string;
}>;

const SAUDI_VIEW: [number, number] = [24.1, 44.5];

type MapState = {
  L: typeof Leaflet;
  map: Leaflet.Map;
  layer: Leaflet.LayerGroup;
  markers: Map<string, Leaflet.Marker>;
  fitted: boolean;
  /** A selection not yet shown (the map or its marker was not ready). */
  pendingFocus: boolean;
};

function textElement(title: string, detail: string): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "gps-map-tooltip";
  const strong = document.createElement("strong");
  strong.textContent = title;
  const span = document.createElement("span");
  span.textContent = detail;
  wrap.append(strong, span);
  return wrap;
}

function locatedBounds(L: typeof Leaflet, people: readonly LivePerson[]): Leaflet.LatLngBounds | null {
  const points = people.flatMap((person) => (person.lat !== null && person.lng !== null ? [L.latLng(person.lat, person.lng)] : []));
  return points.length > 0 ? L.latLngBounds(points) : null;
}

export function GpsLiveMap({ people, zones, selectedId, focusKey, onSelect, label, fitAllLabel, attribution, describe, tone }: Props) {
  const tx = useContentText();
  const containerRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef<MapState | null>(null);
  const latest = useRef({ people, zones, selectedId, onSelect, describe, tone, attribution });
  useEffect(() => {
    latest.current = { people, zones, selectedId, onSelect, describe, tone, attribution };
  });

  /**
   * Shows the selected person: flies to their marker, or to their trip route
   * when no position is known yet. Returns false when there is nothing to show yet.
   */
  const focusSelected = useCallback((): boolean => {
    const state = stateRef.current;
    const id = latest.current.selectedId;
    if (!state || !id) return false;
    const marker = state.markers.get(id);
    const person = latest.current.people.find((candidate) => candidate.userId === id);
    if (marker) {
      state.map.flyTo(marker.getLatLng(), Math.max(state.map.getZoom(), 15), { duration: 0.6 });
      marker.openTooltip();
    } else if (person?.tripRoute) {
      const { start, end } = person.tripRoute;
      state.map.flyToBounds(state.L.latLngBounds([[start.lat, start.lng], [end.lat, end.lng]]).pad(0.3), { maxZoom: 15, duration: 0.6 });
    } else {
      return false;
    }
    // Stacked layout (narrow screens): bring the map into view.
    const box = containerRef.current?.getBoundingClientRect();
    if (box && (box.bottom < 0 || box.top > window.innerHeight)) containerRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    return true;
  }, []);

  const draw = useCallback(() => {
    const state = stateRef.current;
    if (!state) return;
    const { L, layer, markers, map } = state;
    const { people: current, zones: currentZones } = latest.current;
    layer.clearLayers();
    markers.clear();

    for (const zone of currentZones) {
      if (!zone.active || zone.lat === null || zone.lng === null || zone.radiusM === null) continue;
      L.circle([zone.lat, zone.lng], { radius: zone.radiusM, className: "gps-map-geofence", weight: 2, dashArray: "5 5" })
        .bindTooltip(textElement(tx(zone.name), ""), { direction: "top" })
        .addTo(layer);
    }

    for (const person of current) {
      if (person.tripRoute) {
        const { start, end } = person.tripRoute;
        L.polyline([[start.lat, start.lng], [end.lat, end.lng]], { className: `gps-map-route ${latest.current.tone(person)}`, weight: 4, dashArray: "8 8" }).addTo(layer);
        L.circleMarker([end.lat, end.lng], { radius: 6, className: "gps-map-destination", weight: 3 })
          .bindTooltip(textElement(tx(person.tripDestination) ?? "", ""), { direction: "top" })
          .addTo(layer);
      }
      if (person.lat === null || person.lng === null) continue;
      const icon = L.divIcon({
        className: "",
        html: `<div class="gps-map-pin ${latest.current.tone(person)}"><span></span></div>`,
        iconSize: [30, 30],
        iconAnchor: [15, 28],
        tooltipAnchor: [0, -26],
      });
      const selected = person.userId === latest.current.selectedId;
      const marker = L.marker([person.lat, person.lng], { icon, keyboard: true, title: person.name, alt: person.name, zIndexOffset: selected ? 1000 : 0 })
        .bindTooltip(textElement(person.name, latest.current.describe(person)), { direction: "top" })
        .on("click", () => latest.current.onSelect(person.userId))
        .addTo(layer);
      markers.set(person.userId, marker);
      // Keep the selected person labelled across refreshes.
      if (selected && !state.pendingFocus) marker.openTooltip();
    }

    if (!state.fitted) {
      const bounds = locatedBounds(L, current);
      if (bounds) {
        map.fitBounds(bounds.pad(0.3), { maxZoom: 14 });
        state.fitted = true;
      }
    }

    if (state.pendingFocus && focusSelected()) state.pendingFocus = false;
  }, [focusSelected, tx]);

  // Create the map once.
  useEffect(() => {
    let cancelled = false;
    void import("leaflet").then((L) => {
      if (cancelled || !containerRef.current || stateRef.current) return;
      const map = L.map(containerRef.current, { zoomControl: false, attributionControl: true, worldCopyJump: true }).setView(SAUDI_VIEW, 5);
      L.control.zoom({ position: "topleft" }).addTo(map);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: `<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">${latest.current.attribution.replace(/[<>&"]/g, "")}</a>`,
      }).addTo(map);
      // A card selected while the map was loading is shown once it is ready.
      stateRef.current = { L, map, layer: L.layerGroup().addTo(map), markers: new Map(), fitted: false, pendingFocus: latest.current.selectedId !== null };
      draw();
    });
    return () => {
      cancelled = true;
      removeMap(stateRef.current?.map);
      stateRef.current = null;
    };
  }, [draw]);

  // Redraw on new data (keeps the user's pan and zoom).
  useEffect(() => {
    draw();
  }, [draw, people, zones]);

  // Selecting a card (again) shows its location; redraw so the marker comes to the front.
  useEffect(() => {
    const state = stateRef.current;
    if (!selectedId || !state) return;
    state.pendingFocus = true;
    draw();
  }, [draw, selectedId, focusKey]);

  const fitAll = () => {
    const state = stateRef.current;
    if (!state) return;
    const bounds = locatedBounds(state.L, latest.current.people);
    if (bounds) state.map.fitBounds(bounds.pad(0.3), { maxZoom: 14 });
    else state.map.setView(SAUDI_VIEW, 5);
  };

  return (
    <>
      <div ref={containerRef} className="gps-leaflet" role="application" aria-label={label} />
      <button type="button" className="btn secondary sm gps-map-fit" onClick={fitAll}>{fitAllLabel}</button>
    </>
  );
}
