"use client";

import { useOffline } from "./offline-provider";

/** "On your device only", under a record (a task, a trip, a card) with something that was not sent yet. */
export function OnDevice({ record }: Readonly<{ record: object }>) {
  const offline = useOffline();
  if (!offline || !("onDevice" in record) || !record.onDevice) return null;
  return <small className="on-device">{offline.copy.saved.mark}</small>;
}

/** Records made here that the page's own list cannot show yet. */
export function OnDeviceRows({ rows }: Readonly<{ rows: readonly Readonly<{ id: string; title: string; note?: string | null; time?: string }>[] }>) {
  if (rows.length === 0) return null;
  return (
    <div className="row-list">
      {rows.map((row) => (
        <div className="row-item" key={row.id}>
          <div className="row-text">
            <strong dir="auto">{row.title}</strong>
            {row.note ? <small dir="auto">{row.note}</small> : null}
            {row.time ? <small>{row.time}</small> : null}
            <OnDevice record={{ onDevice: true }} />
          </div>
        </div>
      ))}
    </div>
  );
}
