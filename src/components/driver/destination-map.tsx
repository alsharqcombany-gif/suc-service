"use client";

import "leaflet/dist/leaflet.css";
import { useEffect, useRef } from "react";
import type * as Leaflet from "leaflet";
import type { LatLng } from "@/features/tracking/geo";
import { useContentText } from "@/components/i18n/content-text";

export type DestinationZone = Readonly<{ type: "branch" | "center"; id: string; name: string; lat: number; lng: number }>;

type Props = Readonly<{
  label: string;
  attribution: string;
  zones: readonly DestinationZone[];
  /** The Driver's current position: the route starts here. */
  start: LatLng | null;
  destination: LatLng | null;
  onPickPoint: (point: LatLng) => void;
  onPickZone: (zone: DestinationZone) => void;
  /** Draw the line from `start` to `destination` (default). Off when the point is only a place, not a trip. */
  route?: boolean;
}>;

type MapState = { L: typeof Leaflet; map: Leaflet.Map; layer: Leaflet.LayerGroup; centred: boolean };

const SAUDI_VIEW: [number, number] = [24.1, 44.5];

function text(value: string): HTMLElement {
  const element = document.createElement("strong");
  element.textContent = value;
  return element;
}

/**
 * Driver destination picker (2026-12-10): street map; a tap sets the
 * destination point, a tap on a branch/workshop picks it. The planned route
 * (current position → destination) is drawn as a dashed line, as on the
 * Admin trip maps. Names are set as text because they are user-supplied.
 */
export function DestinationMap({ label, attribution, zones, start, destination, onPickPoint, onPickZone, route = true }: Props) {
  const tx = useContentText();
  const containerRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef<MapState | null>(null);
  const latest = useRef({ attribution, zones, start, destination, onPickPoint, onPickZone, route, tx });
  useEffect(() => {
    latest.current = { attribution, zones, start, destination, onPickPoint, onPickZone, route, tx };
  });

  const draw = () => {
    const state = stateRef.current;
    if (!state) return;
    const { L, layer, map } = state;
    const data = latest.current;
    layer.clearLayers();
    for (const zone of data.zones) {
      L.circleMarker([zone.lat, zone.lng], { radius: 7, className: "gps-map-destination", weight: 3, bubblingMouseEvents: false })
        .bindTooltip(text(data.tx(zone.name)), { direction: "top" })
        .on("click", () => latest.current.onPickZone(zone))
        .addTo(layer);
    }
    if (data.start) {
      L.circleMarker([data.start.lat, data.start.lng], { radius: 6, className: "driver-map-start", weight: 3, interactive: false }).addTo(layer);
    }
    if (data.destination) {
      if (data.start && data.route) {
        L.polyline([[data.start.lat, data.start.lng], [data.destination.lat, data.destination.lng]], { className: "gps-map-route", weight: 4, dashArray: "8 8", interactive: false }).addTo(layer);
      }
      const icon = L.divIcon({ className: "", html: `<div class="gps-map-pin tone-danger"><span></span></div>`, iconSize: [30, 30], iconAnchor: [15, 28] });
      L.marker([data.destination.lat, data.destination.lng], { icon, interactive: false, keyboard: false }).addTo(layer);
    }
    // Centre once on the Driver; later picks keep the view the Driver chose.
    if (!state.centred && data.start) {
      map.setView([data.start.lat, data.start.lng], 13);
      state.centred = true;
    }
  };

  useEffect(() => {
    let cancelled = false;
    void import("leaflet").then((L) => {
      if (cancelled || !containerRef.current || stateRef.current) return;
      const map = L.map(containerRef.current, { zoomControl: true, attributionControl: true }).setView(SAUDI_VIEW, 5);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: `<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">${latest.current.attribution.replace(/[<>&"]/g, "")}</a>`,
      }).addTo(map);
      map.on("click", (event: Leaflet.LeafletMouseEvent) => latest.current.onPickPoint({ lat: event.latlng.lat, lng: event.latlng.lng }));
      stateRef.current = { L, map, layer: L.layerGroup().addTo(map), centred: false };
      // A point chosen earlier is shown up close until the current position is known.
      const { start: from, destination: chosen } = latest.current;
      if (!from && chosen) map.setView([chosen.lat, chosen.lng], 15);
      draw();
      // The dialog may still be laying out when the map is created.
      setTimeout(() => stateRef.current?.map.invalidateSize(), 50);
    });
    return () => {
      cancelled = true;
      stateRef.current?.map.remove();
      stateRef.current = null;
    };
  }, []);

  useEffect(() => {
    draw();
  }, [zones, start, destination, tx]);

  return <div ref={containerRef} className="driver-destination-map" role="application" aria-label={label} />;
}
