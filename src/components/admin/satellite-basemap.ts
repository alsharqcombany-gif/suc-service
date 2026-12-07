import type * as Leaflet from "leaflet";

/** Satellite imagery with place labels, as in the Admin prototype (trip detail and movement history maps). */
export function addSatelliteBasemap(L: typeof Leaflet, map: Leaflet.Map): void {
  L.tileLayer("https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}", {
    maxZoom: 19,
    attribution: "Tiles &copy; Esri, Maxar, Earthstar Geographics, and the GIS User Community",
  }).addTo(map);
  L.tileLayer("https://services.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}", {
    maxZoom: 19,
    opacity: 0.9,
  }).addTo(map);
}
