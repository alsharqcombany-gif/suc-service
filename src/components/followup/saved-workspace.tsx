"use client";

import Link from "next/link";
import { useState } from "react";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { fill, formatters } from "@/components/fleet/format";
import { STAGE_TONE } from "@/components/fleet/tones";
import { useToast } from "@/components/fleet/toast";
import { cardCode, STAGES, type Stage } from "@/features/maintenance/model";
import { VEHICLE_STATUSES, type VehicleStatus } from "@/features/monitor/model";
import { filterSaved, SAVED_KINDS, type SavedEntry, type SavedKind } from "@/features/saved/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { SaveToggle } from "./save-toggle";

type Props = Readonly<{ locale: Locale; messages: Messages; entries: SavedEntry[]; generatedAt: string }>;

const isStage = (value: string): value is Stage => (STAGES as readonly string[]).includes(value);
const isVehicleStatus = (value: string): value is VehicleStatus => (VEHICLE_STATUSES as readonly string[]).includes(value);

/** Follow-up Saved: the user's bookmarked vehicles and maintenance cards. */
export function SavedWorkspace({ locale, messages, entries: initial, generatedAt }: Props) {
  const copy = messages.monitor.saved;
  const fleet = messages.fleet;
  const toast = useToast();
  const format = formatters(locale);
  const now = Date.parse(generatedAt);
  const [entries, setEntries] = useState(initial);
  const [kind, setKind] = useState<SavedKind | "all">("all");
  const shown = filterSaved(entries, kind);

  function removed(entry: SavedEntry) {
    setEntries((current) => current.filter((item) => !(item.kind === entry.kind && item.id === entry.id)));
    toast.show(copy.removed);
  }

  return (
    <>
      <DashboardHeader
        title={copy.title}
        description={copy.description}
        messages={messages}
        showControls={false}
        showHeaderImage={false}
        action={<Link className="btn" href={`/vehicles`}>{copy.vehiclesLink}</Link>}
      />
      <article className="panel span-all">
        <header className="panel-head">
          <div className="panel-title">
            <h2>{copy.title}</h2>
            <p aria-live="polite">{entries.length ? fill(copy.summary, { count: format.number(entries.length) }) : copy.empty}</p>
          </div>
          <div className="notification-tabs" role="tablist" aria-label={copy.title}>
            {(["all", ...SAVED_KINDS] as const).map((key) => (
              <button key={key} type="button" role="tab" aria-selected={kind === key} className={`btn compact ${kind === key ? "primary" : "secondary"}`} onClick={() => setKind(key)}>
                {copy.tabs[key]}
              </button>
            ))}
          </div>
        </header>
        {shown.length === 0 ? (
          <div className="empty-state centered">
            <strong>{copy.empty}</strong>
            <p>{copy.emptyHint}</p>
          </div>
        ) : (
          <div className="row-list">
            {shown.map((entry) => {
              const href = entry.kind === "vehicle" ? `/vehicles/${entry.id}` : `/cards/${entry.id}`;
              return (
                <div className="row-item" key={`${entry.kind}:${entry.id}`}>
                  <div className="row-text">
                    <Link href={href}>
                      <strong>{entry.kind === "vehicle" ? entry.plate : `${cardCode(entry.number)} · ${entry.plate ?? "—"}`}</strong>
                    </Link>
                    <small>
                      {copy.kinds[entry.kind]}
                      {" · "}
                      {entry.kind === "vehicle"
                        ? [entry.description, entry.branch].filter(Boolean).join(" · ") || "—"
                        : [entry.title, entry.branch].filter(Boolean).join(" · ")}
                      {" · "}
                      {fill(copy.savedAt, { time: format.ago(entry.savedAt, now) })}
                    </small>
                  </div>
                  {entry.kind === "vehicle"
                    ? <span className="status sm">{isVehicleStatus(entry.status) ? fleet.vehicleStatuses[entry.status] : entry.status}</span>
                    : <span className={`status sm ${isStage(entry.stage) ? STAGE_TONE[entry.stage] : ""}`}>{isStage(entry.stage) ? fleet.stages[entry.stage] : entry.stage}</span>}
                  <SaveToggle kind={entry.kind} id={entry.id} initial messages={messages} compact onChange={(saved) => { if (!saved) removed(entry); }} onError={toast.show} />
                </div>
              );
            })}
          </div>
        )}
      </article>
      {toast.node}
    </>
  );
}
