"use client";

import Link from "next/link";
import { useState } from "react";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { fill, formatters } from "@/components/fleet/format";
import { BranchIcon, CarIcon } from "@/components/fleet/modal-icons";
import { STAGE_TONE } from "@/components/fleet/tones";
import { useToast } from "@/components/fleet/toast";
import { cardCode, STAGES, type Stage } from "@/features/maintenance/model";
import { VEHICLE_STATUSES, type VehicleStatus } from "@/features/monitor/model";
import { filterSaved, SAVED_KINDS, type SavedEntry, type SavedKind } from "@/features/saved/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { SaveToggle } from "./save-toggle";

/** `admin`: vehicles only, opened on the Admin branch vehicle profile (2026-12-13); Admin has no card pages. */
export type SavedVariant = "followup" | "admin";

type Props = Readonly<{ locale: Locale; messages: Messages; entries: SavedEntry[]; generatedAt: string; variant?: SavedVariant }>;

const isStage = (value: string): value is Stage => (STAGES as readonly string[]).includes(value);
const isVehicleStatus = (value: string): value is VehicleStatus => (VEHICLE_STATUSES as readonly string[]).includes(value);

/** Where a saved entry opens for this variant; null when the viewer has no page for it. */
function entryHref(entry: SavedEntry, variant: SavedVariant): string | null {
  if (variant === "followup") return entry.kind === "vehicle" ? `/vehicles/${entry.id}` : `/cards/${entry.id}`;
  return entry.kind === "vehicle" && entry.branchId ? `/branches/${entry.branchId}/vehicles/${entry.id}` : null;
}

/** Saved: the user's bookmarked vehicles and maintenance cards (Follow-up), or vehicles (Admin). */
export function SavedWorkspace({ locale, messages, entries: initial, generatedAt, variant = "followup" }: Props) {
  const copy = messages.monitor.saved;
  const fleet = messages.fleet;
  const toast = useToast();
  const format = formatters(locale);
  const now = Date.parse(generatedAt);
  const admin = variant === "admin";
  const [entries, setEntries] = useState(() => (admin ? initial.filter((entry) => entry.kind === "vehicle") : initial));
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
        description={admin ? copy.adminDescription : copy.description}
        messages={messages}
        showControls={false}
        showHeaderImage={false}
        action={admin
          ? <Link className="btn" href={`/branches`}><BranchIcon />{messages.navigation.adminPages.branches}</Link>
          : <Link className="btn" href={`/vehicles`}><CarIcon />{copy.vehiclesLink}</Link>}
      />
      <article className="panel span-all">
        <header className="panel-head">
          <div className="panel-title">
            <h2>{copy.title}</h2>
            <p aria-live="polite">{entries.length ? fill(copy.summary, { count: format.number(entries.length) }) : copy.empty}</p>
          </div>
          {admin ? null : <div className="notification-tabs" role="tablist" aria-label={copy.title}>
            {(["all", ...SAVED_KINDS] as const).map((key) => (
              <button key={key} type="button" role="tab" aria-selected={kind === key} className={`btn compact ${kind === key ? "primary" : "secondary"}`} onClick={() => setKind(key)}>
                {copy.tabs[key]}
              </button>
            ))}
          </div>}
        </header>
        {shown.length === 0 ? (
          <div className="empty-state centered">
            <strong>{copy.empty}</strong>
            <p>{admin ? copy.adminEmptyHint : copy.emptyHint}</p>
          </div>
        ) : (
          <div className="row-list">
            {shown.map((entry) => {
              const href = entryHref(entry, variant);
              const name = <strong>{entry.kind === "vehicle" ? entry.plate : `${cardCode(entry.number)} · ${entry.plate ?? "—"}`}</strong>;
              return (
                <div className="row-item" key={`${entry.kind}:${entry.id}`}>
                  <div className="row-text">
                    {href ? <Link href={href}>{name}</Link> : name}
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
