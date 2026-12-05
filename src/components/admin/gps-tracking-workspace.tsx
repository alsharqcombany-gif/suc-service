import type { Messages } from "@/i18n/types";

type Props = Readonly<{ messages: Messages }>;

/**
 * Static OpenStreetMap basemap at zoom 5: a 9 × 7 block of 256 px tiles
 * (x 16–24, y 10–16), large enough to cover the panel on wide screens.
 * The block is positioned so Saudi Arabia (about 24°N, 45°E, tile point
 * x 20.0, y 13.78) sits at the centre of the panel; see `.gps-map-raster`.
 */
const TILE_ZOOM = 5;
const TILE_COLUMNS = 9;
const TILE_ROWS = 7;
const FIRST_TILE = { x: 16, y: 10 };
const MAP_TILES = Array.from({ length: TILE_COLUMNS * TILE_ROWS }, (_, index) => ({
  x: FIRST_TILE.x + (index % TILE_COLUMNS),
  y: FIRST_TILE.y + Math.floor(index / TILE_COLUMNS),
}));

export function GpsTrackingWorkspace({ messages }: Props) {
  const copy = messages.gpsTracking;

  return (
    <section className="gps-tracking-layout" aria-label={copy.mapTitle}>
      <aside className="panel gps-people-panel" aria-labelledby="gps-people-title">
        <header className="panel-head">
          <div className="panel-title">
            <h2 id="gps-people-title">{copy.peopleTitle}</h2>
            <p>{copy.noLocationsDescription}</p>
          </div>
        </header>
        <div className="empty-state centered gps-people-empty">
          <strong>{copy.noLocationsTitle}</strong>
          <p>{copy.sourcePendingDescription}</p>
        </div>
      </aside>

      <section className="gps-map-panel" aria-label={copy.mapTitle}>
        <div className="gps-map-raster" role="img" aria-label={copy.mapTitle}>
          {MAP_TILES.map(({ x, y }) => (
            <img
              className="gps-map-tile"
              key={`${x}-${y}`}
              src={`https://tile.openstreetmap.org/${TILE_ZOOM}/${x}/${y}.png`}
              alt=""
              width="256"
              height="256"
              loading="lazy"
              decoding="async"
              draggable={false}
            />
          ))}
        </div>
        <div className="gps-map-status" role="status">
          <span className="gps-map-status-dot" aria-hidden="true" />
          <span>{copy.regionLabel} · {copy.sourcePendingTitle}</span>
        </div>
        <a className="gps-map-attribution" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">
          {copy.mapAttribution}
        </a>
      </section>
    </section>
  );
}
