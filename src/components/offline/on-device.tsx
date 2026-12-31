"use client";

import { isUnsent, jobOf } from "@/features/offline/model";
import { useOffline } from "./offline-provider";

/** Under a record (a task, a trip, a card) with something not sent yet: "Sending" while it is on its way, "Waiting to be sent" while another one goes first, "On your device only" while it has to wait. */
export function OnDevice({ record }: Readonly<{ record: object }>) {
  const offline = useOffline();
  if (!offline || !("onDevice" in record) || !record.onDevice) return null;
  const { online, pause, ops, uploading } = offline.state;
  // Not one that failed, waits for a retry or needs the person: those really are on the device only.
  const sending = online && !pause && ops.some((op) => op.state === "syncing" || (op.state === "pending" && op.attempts === 0 && op.nextAttemptAt === 0));
  const id = "id" in record ? record.id : null;
  const waits = sending && uploading !== null && ops.some((op) => op.entityId !== null && op.entityId === id && isUnsent(op) && jobOf(op)?.key !== uploading.key);
  return <small className={`on-device${sending ? " is-sending" : ""}`}>{waits ? offline.copy.states.pending : sending ? offline.copy.page.syncing : offline.copy.saved.mark}</small>;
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
