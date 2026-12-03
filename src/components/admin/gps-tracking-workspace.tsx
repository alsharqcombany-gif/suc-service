import type { Messages } from "@/i18n/types";

type Props = Readonly<{ messages: Messages }>;

const MAP_EMBED_URL = "https://www.openstreetmap.org/export/embed.html?bbox=33.5%2C16%2C56.7%2C32.5&layer=map";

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
        <iframe className="gps-map-frame" title={copy.mapTitle} src={MAP_EMBED_URL} loading="lazy" />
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
