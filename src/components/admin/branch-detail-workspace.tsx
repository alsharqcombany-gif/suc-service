"use client";

import { useEffect, useState } from "react";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { fill, formatters } from "@/components/fleet/format";
import { PRIORITY_TONE, STAGE_TONE } from "@/components/fleet/tones";
import { fetchBranchDetail } from "@/features/branches/detail-actions";
import type { BranchDetail } from "@/features/branches/detail";
import type { Priority, Stage } from "@/features/maintenance/model";
import type { BranchDirectoryRow } from "@/data/branch-directory";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{
  branch: BranchDirectoryRow;
  locale: Locale;
  messages: Messages;
  onBack: () => void;
}>;

export function BranchDetailWorkspace({ branch, locale, messages, onBack }: Props) {
  const copy = messages.branchDirectory;
  const fleet = messages.fleet;
  const format = formatters(locale);
  // null = loading, "error" = failed; reloaded whenever another branch (or a refreshed row) is shown.
  const [detail, setDetail] = useState<BranchDetail | "error" | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    fetchBranchDetail(branch.id).then(
      (result) => { if (!cancelled) setDetail(result.ok ? result.detail : "error"); },
      () => { if (!cancelled) setDetail("error"); },
    );
    return () => { cancelled = true; };
  }, [branch.id, branch.vehicles, branch.openCards, attempt]);
  const retry = () => { setDetail(null); setAttempt((value) => value + 1); };
  const label = <T extends string>(map: Readonly<Record<string, string>>, value: T) => map[value] ?? value;

  function panelState(empty: string, hasItems: boolean) {
    if (detail === null) return <div className="empty-state centered branch-detail-empty" role="status" aria-busy="true"><strong>{copy.detailLoading}</strong></div>;
    if (detail === "error") {
      return (
        <div className="empty-state centered branch-detail-empty" role="alert">
          <strong>{copy.detailLoadError}</strong>
          <button type="button" className="btn" onClick={retry}>{copy.retry}</button>
        </div>
      );
    }
    return hasItems ? null : <div className="empty-state centered branch-detail-empty"><strong>{empty}</strong></div>;
  }
  const numberFormat = new Intl.NumberFormat(locale);
  const currencyFormat = new Intl.NumberFormat(locale, { style: "currency", currency: "SAR", maximumFractionDigits: 0 });
  const percentFormat = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  const formatCount = (value?: number | null) => value == null ? "—" : numberFormat.format(value);
  const vehicleStatusNote = copy.vehicleStatusNote
    .replace("{maintenance}", formatCount(branch.inMaintenanceVehicles))
    .replace("{delayed}", formatCount(branch.delayedVehicles));
  const description = copy.detailDescription
    .replace("{supervisor}", branch.supervisor)
    .replace("{region}", copy.regions[branch.region]);

  const summary = [
    { label: copy.columns.workers, value: formatCount(branch.workers), note: copy.workersNote },
    { label: copy.columns.vehicles, value: numberFormat.format(branch.vehicles), note: copy.vehiclesNote },
    { label: copy.vehicleStatus, value: `${formatCount(branch.operationalVehicles)} ${copy.columns.operationalVehicles}`, note: vehicleStatusNote },
    { label: copy.columns.completion, value: branch.completion == null ? "—" : percentFormat.format(branch.completion / 100), note: copy.completionNote },
    { label: copy.columns.totalCost, value: branch.totalCost == null ? "—" : currencyFormat.format(branch.totalCost), note: copy.totalCostNote },
    { label: copy.columns.paid, value: branch.paid == null ? "—" : currencyFormat.format(branch.paid), note: copy.paidNote },
    { label: copy.columns.remaining, value: branch.remaining == null ? "—" : currencyFormat.format(branch.remaining), note: copy.remainingNote },
    { label: copy.columns.openCards, value: numberFormat.format(branch.openCards), note: copy.openCardsNote },
  ];

  return (
    <>
      <button type="button" className="back-link branch-detail-back" onClick={onBack}>
        <span aria-hidden="true">→</span>{copy.backToBranches}
      </button>
      <DashboardHeader
        title={branch.name}
        description={description}
        messages={messages}
        showControls={false}
        showHeaderImage={false}
        action={<span className="status tone-brand">{copy.regions[branch.region]}</span>}
      />
      <section className="stat-grid branch-detail-summary-grid" aria-label={copy.detailTitle}>
        {summary.map((item) => (
          <article className="stat-card" key={item.label}>
            <span className="stat-label">{item.label}</span>
            <strong className="stat-value">{item.value}</strong>
            <span className="stat-note">{item.note}</span>
          </article>
        ))}
      </section>
      <section className="branch-detail-grid" aria-label={copy.detailTitle}>
        <article className="panel branch-detail-panel">
          <header className="panel-head">
            <div className="panel-title">
              <h2>{copy.teamTitle}</h2>
              <p>{copy.teamDescription}</p>
            </div>
          </header>
          {panelState(copy.teamEmpty, typeof detail === "object" && detail !== null && detail.team.length > 0) ?? (
            <ul className="branch-detail-list">
              {(detail as BranchDetail).team.map((member) => (
                <li key={member.id}>
                  <span className="icon-tile tone-brand" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm-7 8a7 7 0 0 1 14 0" /></svg></span>
                  <div>
                    <strong>{member.name}</strong>
                    <small>{member.branchSupervisor ? copy.teamBranchSupervisor : copy.teamVehicleSupervisor}</small>
                  </div>
                  <span className="status sm no-dot tone-neutral">{fill(copy.teamVehicles, { count: format.number(member.vehicles) })}</span>
                </li>
              ))}
            </ul>
          )}
        </article>
        <article className="panel branch-detail-panel">
          <header className="panel-head">
            <div className="panel-title">
              <h2>{copy.vehiclesTitle}</h2>
              <p>{copy.vehiclesDescription}</p>
            </div>
          </header>
          {panelState(copy.vehiclesEmpty, typeof detail === "object" && detail !== null && detail.vehicles.length > 0) ?? (
            <ul className="branch-detail-list">
              {(detail as BranchDetail).vehicles.map((vehicle) => (
                <li key={vehicle.id}>
                  <span className="icon-tile tone-brand" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M3 10h18v9H3zM5 10l2-6h10l2 6M6 19v2m12-2v2" /></svg></span>
                  <div>
                    <strong dir="auto">{vehicle.plate}</strong>
                    <small>
                      {[vehicle.description, vehicle.supervisor ? fill(copy.vehicleSupervisor, { name: vehicle.supervisor }) : null].filter(Boolean).join(" · ")}
                    </small>
                    <span className="branch-detail-badges">
                      {vehicle.card ? (
                        <>
                          <span className="status sm no-dot tone-neutral">MC-{vehicle.card.number}</span>
                          <span className={`status sm ${STAGE_TONE[vehicle.card.stage as Stage] ?? "tone-neutral"}`}>{label(fleet.stages, vehicle.card.stage)}</span>
                          <span className={`status sm ${PRIORITY_TONE[vehicle.card.priority as Priority] ?? "tone-neutral"}`}>{label(fleet.priorities, vehicle.card.priority)}</span>
                          {vehicle.card.dueAt ? <small>{fill(copy.vehicleCardDue, { date: format.date(vehicle.card.dueAt) })}</small> : null}
                        </>
                      ) : <small>{copy.vehicleNoCard}</small>}
                    </span>
                  </div>
                  <span className={`status sm ${vehicle.status === "operational" ? "tone-success" : vehicle.status === "in_maintenance" ? "tone-warning" : "tone-info"}`}>{label(fleet.vehicleStatuses, vehicle.status)}</span>
                </li>
              ))}
            </ul>
          )}
        </article>
      </section>
    </>
  );
}
