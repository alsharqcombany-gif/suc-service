"use client";

import "leaflet/dist/leaflet.css";
import { useEffect, useRef } from "react";
import type * as Leaflet from "leaflet";
import type { LatLng } from "@/features/tracking/geo";
import { FIX_MAP_URL } from "@/features/tracking/road";
import { removeMap } from "@/features/tracking/remove-map";
import { nameDirection } from "@/components/fleet/format";
import { useContentText } from "@/components/i18n/content-text";

export type DestinationZone = Readonly<{ type: "branch" | "center"; id: string; name: string; lat: number; lng: number }>;

type Props = Readonly<{
  label: string;
  attribution: string;
  zones: readonly DestinationZone[];
  /** The Driver's current position: the route starts here. */
  start: LatLng | null;
  destination: LatLng | null;
  /** Written over the pin (user request 2026-12-30); nothing while the place has no name. */
  destinationName?: string | null;
  onPickPoint: (point: LatLng) => void;
  onPickZone: (zone: DestinationZone) => void;
  /** The branch the map opens on while neither a place nor the current position is known. */
  home?: LatLng | null;
  /** The road from `start` to `destination`; null: there is none to draw, so a dashed straight line stands for it; undefined: still being looked for. */
  road?: readonly LatLng[] | null;
  /** Words of the link that corrects the map, named beside the source once a road is drawn. */
  fixMapLabel?: string;
  /** Draw the line from `start` to `destination` (default). Off when the point is only a place, not a trip. */
  route?: boolean;
}>;

type MapState = { L: typeof Leaflet; map: Leaflet.Map; layer: Leaflet.LayerGroup; centred: boolean; /** The place last shown. */ seen: LatLng | null; /** The place was pressed on the map itself, so it is already in view. */ pressed: boolean; /** The name over the pin, for the room it needs. */ name: HTMLElement | null; /** The way last brought into view as a whole. */ way: string | null; source: string | null };

/** Only when nothing is known at all, not even one branch. */
const SAUDI_VIEW: [number, number] = [24.1, 44.5];
const PLACE_ZOOM = 15;
const CITY_ZOOM = 13;

function text(value: string): HTMLElement {
  const element = document.createElement("strong");
  element.textContent = value;
  element.dir = nameDirection(value);
  return element;
}

/** The room kept free around what is brought into view: the name over the pin is not cut by the edge of the map. */
function room({ name }: MapState): { paddingTopLeft: [number, number]; paddingBottomRight: [number, number] } {
  const side = name ? Math.max(36, Math.ceil(name.offsetWidth / 2) + 8) : 36;
  return { paddingTopLeft: [side, name ? name.offsetHeight + 44 : 36], paddingBottomRight: [side, 36] };
}

function showWay(state: MapState, { start, destination, road }: Pick<Props, "start" | "destination" | "road">) {
  const { L, map } = state;
  if (start && destination) map.fitBounds(L.latLngBounds([start, ...(road ?? []), destination].map((point) => [point.lat, point.lng])), { ...room(state), maxZoom: PLACE_ZOOM + 1 });
}

/**
 * Driver destination picker (2026-12-10): street map; a tap sets the
 * destination point, a tap on a branch/workshop picks it. The road from the
 * current position to the destination is drawn and brought into view as a whole
 * (user request 2026-12-30); without a road, a dashed straight line as on the Admin trip maps. Names are set as text because they are user-supplied.
 * It opens on the chosen place, else the current position, else the person's branch, else all branches, never on the
 * whole country (user request 2026-12-30); a place chosen outside the map (written, or from a list) is brought into view.
 */
export function DestinationMap({ label, attribution, zones, start, destination, destinationName = null, onPickPoint, onPickZone, home = null, route = true, road, fixMapLabel }: Props) {
  const tx = useContentText();
  const containerRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef<MapState | null>(null);
  const latest = useRef({ attribution, zones, start, destination, destinationName, onPickPoint, onPickZone, home, route, road, fixMapLabel, tx });
  useEffect(() => {
    latest.current = { attribution, zones, start, destination, destinationName, onPickPoint, onPickZone, home, route, road, fixMapLabel, tx };
  });

  const draw = () => {
    const state = stateRef.current;
    if (!state) return;
    const { L, layer, map } = state;
    const data = latest.current;
    layer.clearLayers();
    state.name = null;
    for (const zone of data.zones) {
      const point = L.circleMarker([zone.lat, zone.lng], { radius: 7, className: "gps-map-destination", weight: 3, bubblingMouseEvents: false })
        .on("click", () => { state.pressed = true; latest.current.onPickZone(zone); })
        .addTo(layer);
      // The chosen one has its name over the pin already.
      const named = data.destinationName && data.destination?.lat === zone.lat && data.destination.lng === zone.lng;
      if (!named) point.bindTooltip(text(data.tx(zone.name)), { direction: "top" });
    }
    if (data.start) {
      L.circleMarker([data.start.lat, data.start.lng], { radius: 6, className: "driver-map-start", weight: 3, interactive: false }).addTo(layer);
    }
    if (data.destination) {
      if (data.start && data.route) {
        const ends = [data.start, data.destination];
        const line = data.road ? [ends[0], ...data.road, ends[1]] : ends;
        L.polyline(line.map((point) => [point.lat, point.lng]), data.road ? { className: "gps-map-route", weight: 5, interactive: false } : { className: "gps-map-route", weight: 4, dashArray: "8 8", interactive: false }).addTo(layer);
      }
      const icon = L.divIcon({ className: "", html: `<div class="gps-map-pin tone-danger"><span></span></div>`, iconSize: [30, 30], iconAnchor: [15, 28] });
      const pin = L.marker([data.destination.lat, data.destination.lng], { icon, interactive: false, keyboard: false }).addTo(layer);
      if (data.destinationName) {
        pin.bindTooltip(text(data.destinationName), { permanent: true, direction: "top", offset: [0, -30], opacity: 1, className: "map-place-name" });
        state.name = pin.getTooltip()?.getElement() ?? null;
      }
    }
    if (data.destination && data.destination !== state.seen) {
      if (!state.pressed) map.setView([data.destination.lat, data.destination.lng], Math.max(map.getZoom(), PLACE_ZOOM));
      state.centred = true;
    }
    const inView = data.destination !== state.seen ? state.pressed : true;
    state.seen = data.destination;
    state.pressed = false;
    // The whole way, once for each destination and only when the answer about its road is here.
    const way = data.route && data.start && data.destination && data.road !== undefined ? `${data.start.lat},${data.start.lng};${data.destination.lat},${data.destination.lng}` : null;
    if (way && way !== state.way) showWay(state, latest.current);
    // A name that came to a pin already in view: the map moves only as far as the name needs.
    else if (inView && state.name && data.destination) map.panInside([data.destination.lat, data.destination.lng], room(state));
    if (way) state.way = way;
    const source = data.road && data.fixMapLabel ? `<a href="${FIX_MAP_URL}" target="_blank" rel="noopener noreferrer">${data.fixMapLabel.replace(/[<>&"]/g, "")}</a>` : null;
    if (source !== state.source) {
      if (state.source) map.attributionControl.removeAttribution(state.source);
      if (source) map.attributionControl.addAttribution(source);
      state.source = source;
    }
    // Centre once on the Driver; later picks keep the view the Driver chose.
    if (!state.centred && data.start) {
      map.setView([data.start.lat, data.start.lng], CITY_ZOOM);
      state.centred = true;
    }
  };

  useEffect(() => {
    let cancelled = false;
    void import("leaflet").then((L) => {
      if (cancelled || !containerRef.current || stateRef.current) return;
      const map = L.map(containerRef.current, { zoomControl: true, attributionControl: true });
      const showArea = () => {
        const { home: branch, zones: known } = latest.current;
        if (branch) map.setView([branch.lat, branch.lng], CITY_ZOOM);
        else if (known.length > 0) map.fitBounds(L.latLngBounds(known.map((zone) => [zone.lat, zone.lng])).pad(0.1), { maxZoom: CITY_ZOOM });
        else map.setView(SAUDI_VIEW, 5);
      };
      showArea();
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: `<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">${latest.current.attribution.replace(/[<>&"]/g, "")}</a>`,
      }).addTo(map);
      const state: MapState = { L, map, layer: L.layerGroup().addTo(map), centred: false, seen: null, pressed: false, name: null, way: null, source: null };
      map.on("click", (event: Leaflet.LeafletMouseEvent) => { state.pressed = true; latest.current.onPickPoint({ lat: event.latlng.lat, lng: event.latlng.lng }); });
      stateRef.current = state;
      draw();
      // The dialog may still be laying out when the map is created.
      setTimeout(() => {
        if (stateRef.current !== state) return;
        map.invalidateSize({ pan: false });
        // Measured again with the real size, which decides how close all the branches fit.
        if (!state.centred) showArea();
        else if (state.way) showWay(state, latest.current);
        else if (state.seen) map.setView([state.seen.lat, state.seen.lng], map.getZoom());
      }, 50);
    });
    return () => {
      cancelled = true;
      removeMap(stateRef.current?.map);
      stateRef.current = null;
    };
  }, []);

  useEffect(() => {
    draw();
  }, [zones, start, destination, destinationName, road, tx]);

  return <div ref={containerRef} className="driver-destination-map" role="application" aria-label={label} />;
}
