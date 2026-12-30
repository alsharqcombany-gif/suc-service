import type { Map as LeafletMap } from "leaflet";

/**
 * Takes a map off the page. Leaflet 1.9 finishes an animated zoom 250 ms after it began, also on a map removed
 * meanwhile, and then fails ("_leaflet_pos"): a dialog closed right after a place was chosen. The zoom is ended first.
 */
export function removeMap(map: LeafletMap | undefined): void {
  if (!map) return;
  map.stop();
  (map as unknown as { _animatingZoom: boolean })._animatingZoom = false;
  map.remove();
}
