"use client";

import "leaflet/dist/leaflet.css";
import { useEffect, useRef } from "react";
import type * as Leaflet from "leaflet";
import type { LatLng } from "@/features/tracking/geo";
import { removeMap } from "@/features/tracking/remove-map";
import { addSatelliteBasemap } from "./satellite-basemap";

/**
 * Movement history map (Admin): the recorded GPS path of one trip with start
 * and end markers. The view fits the route whenever another trip is shown.
 * Labels are set as text (never HTML).
 */

type Props = Readonly<{
  label: string;
  /** Changes when another trip is shown; the view is refitted then. */
  routeKey: string | null;
  path: readonly LatLng[];
  /** False while the trip is open: the last point is the latest position, not the end. */
  ended: boolean;
  startLabel: string;
  endLabel: string;
}>;

type MapState = { L: typeof Leaflet; map: Leaflet.Map; layer: Leaflet.LayerGroup; fittedKey: string | null };

const SAUDI_VIEW: [number, number] = [24.1, 44.5];

function text(value: string): HTMLElement {
  const element = document.createElement("strong");
  element.textContent = value;
  return element;
}

export function MovementHistoryMap({ label, routeKey, path, ended, startLabel, endLabel }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef<MapState | null>(null);
  const latest = useRef({ routeKey, path, ended, startLabel, endLabel });
  useEffect(() => {
    latest.current = { routeKey, path, ended, startLabel, endLabel };
  });

  const draw = () => {
    const state = stateRef.current;
    if (!state) return;
    const { L, layer, map } = state;
    const data = latest.current;
    layer.clearLayers();
    const points = data.path.map((point) => [point.lat, point.lng] as [number, number]);
    if (points.length === 0) return;

    if (points.length > 1) {
      // A light casing under the line keeps it readable on satellite imagery.
      L.polyline(points, { className: "history-path-casing", weight: 9 }).addTo(layer);
      L.polyline(points, { className: "trip-detail-path", weight: 5 }).addTo(layer);
    }
    const start = points[0];
    const end = points[points.length - 1];
    L.circleMarker(start, { radius: 8, className: "history-start-marker", weight: 3 })
      .bindTooltip(text(data.startLabel), { direction: "top" })
      .addTo(layer);
    if (points.length > 1) {
      if (data.ended) {
        L.circleMarker(end, { radius: 9, className: "trip-detail-destination", weight: 4 })
          .bindTooltip(text(data.endLabel), { direction: "top" })
          .addTo(layer);
      } else {
        const icon = L.divIcon({ className: "", html: '<div class="gps-map-pin tone-success"><span></span></div>', iconSize: [30, 30], iconAnchor: [15, 28], tooltipAnchor: [0, -26] });
        L.marker(end, { icon, title: data.endLabel, alt: data.endLabel })
          .bindTooltip(text(data.endLabel), { direction: "top" })
          .addTo(layer);
      }
    }
    if (state.fittedKey !== data.routeKey) {
      map.fitBounds(L.latLngBounds(points).pad(0.2), { maxZoom: 17 });
      state.fittedKey = data.routeKey;
    }
  };

  useEffect(() => {
    let cancelled = false;
    let observer: ResizeObserver | null = null;
    void import("leaflet").then((L) => {
      if (cancelled || !containerRef.current || stateRef.current) return;
      const map = L.map(containerRef.current, { zoomControl: true, attributionControl: true }).setView(SAUDI_VIEW, 5);
      addSatelliteBasemap(L, map);
      stateRef.current = { L, map, layer: L.layerGroup().addTo(map), fittedKey: null };
      // The panel changes size between the desktop and mobile layouts.
      observer = new ResizeObserver(() => map.invalidateSize());
      observer.observe(containerRef.current);
      draw();
    });
    return () => {
      cancelled = true;
      observer?.disconnect();
      removeMap(stateRef.current?.map);
      stateRef.current = null;
    };
  }, []);

  useEffect(() => {
    draw();
  }, [routeKey, path, ended, startLabel, endLabel]);

  return <div ref={containerRef} className="trip-detail-leaflet" role="application" aria-label={label} />;
}
