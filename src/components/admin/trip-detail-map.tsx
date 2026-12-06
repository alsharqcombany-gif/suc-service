"use client";

import "leaflet/dist/leaflet.css";
import { useEffect, useRef } from "react";
import type * as Leaflet from "leaflet";
import type { LatLng } from "@/features/tracking/geo";

/**
 * Trip detail map (Admin): satellite basemap as in the Admin prototype, the
 * path travelled on this trip, the planned start → destination line, and the
 * current position. Labels are set as text because names are user-supplied.
 */

type Props = Readonly<{
  label: string;
  name: string;
  destinationLabel: string;
  current: LatLng | null;
  path: readonly LatLng[];
  route: { start: LatLng; end: LatLng } | null;
  tone: string;
}>;

type MapState = { L: typeof Leaflet; map: Leaflet.Map; layer: Leaflet.LayerGroup; fitted: boolean };

const SAUDI_VIEW: [number, number] = [24.1, 44.5];

function text(value: string): HTMLElement {
  const element = document.createElement("strong");
  element.textContent = value;
  return element;
}

export function TripDetailMap({ label, name, destinationLabel, current, path, route, tone }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef<MapState | null>(null);
  const latest = useRef({ name, destinationLabel, current, path, route, tone });
  useEffect(() => {
    latest.current = { name, destinationLabel, current, path, route, tone };
  });

  const draw = () => {
    const state = stateRef.current;
    if (!state) return;
    const { L, layer, map } = state;
    const data = latest.current;
    layer.clearLayers();
    const bounds: [number, number][] = [];

    if (data.route) {
      const { start, end } = data.route;
      L.polyline([[start.lat, start.lng], [end.lat, end.lng]], { className: "gps-map-route", weight: 4, dashArray: "8 8" }).addTo(layer);
      L.circleMarker([start.lat, start.lng], { radius: 6, className: "gps-map-destination", weight: 3 }).addTo(layer);
      L.circleMarker([end.lat, end.lng], { radius: 9, className: "trip-detail-destination", weight: 4 })
        .bindTooltip(text(data.destinationLabel), { direction: "top" })
        .addTo(layer);
      bounds.push([start.lat, start.lng], [end.lat, end.lng]);
    }
    if (data.path.length > 1) {
      L.polyline(data.path.map((point) => [point.lat, point.lng] as [number, number]), { className: "trip-detail-path", weight: 5 }).addTo(layer);
      for (const point of data.path) bounds.push([point.lat, point.lng]);
    }
    if (data.current) {
      const icon = L.divIcon({ className: "", html: `<div class="gps-map-pin ${data.tone}"><span></span></div>`, iconSize: [30, 30], iconAnchor: [15, 28], tooltipAnchor: [0, -26] });
      L.marker([data.current.lat, data.current.lng], { icon, title: data.name, alt: data.name })
        .bindTooltip(text(data.name), { direction: "top", permanent: true })
        .addTo(layer);
      bounds.push([data.current.lat, data.current.lng]);
    }
    if (!state.fitted && bounds.length > 0) {
      map.fitBounds(L.latLngBounds(bounds).pad(0.25), { maxZoom: 15 });
      state.fitted = true;
    }
  };

  useEffect(() => {
    let cancelled = false;
    void import("leaflet").then((L) => {
      if (cancelled || !containerRef.current || stateRef.current) return;
      const map = L.map(containerRef.current, { zoomControl: true, attributionControl: true }).setView(SAUDI_VIEW, 5);
      L.tileLayer("https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
        maxZoom: 19,
        attribution: "Tiles &copy; Esri, Maxar, Earthstar Geographics, and the GIS User Community",
      }).addTo(map);
      L.tileLayer("https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}", {
        maxZoom: 19,
        opacity: 0.9,
      }).addTo(map);
      stateRef.current = { L, map, layer: L.layerGroup().addTo(map), fitted: false };
      draw();
    });
    return () => {
      cancelled = true;
      stateRef.current?.map.remove();
      stateRef.current = null;
    };
  }, []);

  useEffect(() => {
    draw();
  }, [current, path, route, tone]);

  return <div ref={containerRef} className="trip-detail-leaflet" role="application" aria-label={label} />;
}
