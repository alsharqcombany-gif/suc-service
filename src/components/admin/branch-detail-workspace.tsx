"use client";

import { WaitingHere } from "@/components/offline/waiting-here";
import { readOrKept } from "@/features/offline/client/reads";
import { useOffline } from "@/components/offline/offline-provider";
import { useLiveUpdates } from "@/components/layout/live-updates";
import { useEffect, useState } from "react";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { AssignTaskDialog, BranchAssignmentsList } from "@/components/assignments/assignments";
import { fill, formatters } from "@/components/fleet/format";
import { TeamMemberCard, VehicleCard } from "@/components/admin/branch-people";
import { fetchBranchDetail } from "@/features/branches/detail-actions";
import type { BranchDetail } from "@/features/branches/detail";
import { orderTeam, orderVehicles } from "@/features/branches/team-order";
import { ASSIGNABLE_ROLES, type AssignableRole } from "@/features/assignments/model";
import { VEHICLE_STATUSES, type VehicleStatus } from "@/features/monitor/model";
import type { BranchDirectoryRow } from "@/data/branch-directory";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { BackIcon } from "@/components/fleet/modal-icons";
import { BranchCompletionTrend, signedChange } from "@/components/admin/branch-completion-trend";
import { FleetStatusPanel } from "@/components/dashboard/admin-dashboard-charts";
import { useCardTabs } from "@/components/layout/card-tabs";
import { Card } from "@/components/layout/card";
import { useContentText } from "@/components/i18n/content-text";

const STATUS_REFRESH_MS = 60_000;
const STATUS_LIVE_MS = 180_000;

type Props = Readonly<{
  branch: BranchDirectoryRow;
  locale: Locale;
  messages: Messages;
  onBack: () => void;
}>;

export function BranchDetailWorkspace({ branch, locale, messages, onBack }: Props) {
  const tx = useContentText();
  const copy = messages.branchDirectory;
  const format = formatters(locale);
  // null = loading, "error" = failed; reloaded whenever another branch (or a refreshed row) is shown.
  const [detail, setDetail] = useState<BranchDetail | "error" | null>(null);
  const [attempt, setAttempt] = useState(0);
  const offline = useOffline();
  const online = offline?.state.online ?? true;
  useEffect(() => {
    // Without a connection: as it was last shown here, and read again when the connection returns.
    let cancelled = false;
    readOrKept(`branch:${branch.id}`, () => fetchBranchDetail(branch.id)).then(
      (result) => { if (!cancelled) setDetail(result.ok ? result.detail : "error"); },
      () => { if (!cancelled) setDetail(online ? "error" : null); },
    );
    return () => { cancelled = true; };
  }, [branch.id, branch.vehicles, branch.openCards, attempt, online]);
  // The team's statuses are live: read again when something in this branch changed, and on a timer (shifts begin and
  // end by the clock). A failed read keeps what is shown.
  useLiveUpdates(["work", "holds", "trips", "fleet", "people", "tasks"], async () => {
    const result = await readOrKept(`branch:${branch.id}`, () => fetchBranchDetail(branch.id)).catch(() => null);
    if (result?.ok) setDetail(result.detail);
  }, {
    match: (signal) => signal.branch === null || signal.branch === branch.id,
    minGapMs: 3_000,
    wideGapMs: 5_000,
    baseMs: STATUS_REFRESH_MS,
    liveMs: STATUS_LIVE_MS,
  });
  const retry = () => { setDetail(null); setAttempt((value) => value + 1); };
  const [assigning, setAssigning] = useState(false);
  const [assigned, setAssigned] = useState<string | null>(null);
  const assignCopy = messages.assignments;
  const summaryTabs = useCardTabs(copy.cardTabs.label, [copy.cardTabs.overview, copy.cardTabs.fleet, copy.cardTabs.finance]);
  const loaded = typeof detail === "object" && detail !== null ? detail : null;
  const [role, setRole] = useState<AssignableRole | "">("");
  const [vehicleStatus, setVehicleStatus] = useState<VehicleStatus | "">("");
  const team = loaded ? orderTeam(loaded.team, loaded.ratings, role) : [];
  const vehicles = loaded ? orderVehicles(loaded.vehicles, vehicleStatus) : [];

  function panelState(empty: string, hasItems: boolean) {
    if (offline && !online && loaded === null) return <div className="empty-state centered branch-detail-empty" role="status"><strong>{offline.copy.live.unreadTitle}</strong><p>{offline.copy.live.unreadData}</p></div>;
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
    .replace("{region}", copy.allRegions);

  const summary = [
    { group: 1, label: copy.columns.workers, value: formatCount(branch.workers), note: copy.workersNote },
    { group: 2, label: copy.columns.vehicles, value: numberFormat.format(branch.vehicles), note: copy.vehiclesNote },
    { group: 2, label: copy.vehicleStatus, value: `${formatCount(branch.operationalVehicles)} ${copy.columns.operationalVehicles}`, note: vehicleStatusNote },
    {
      group: 1,
      label: copy.columns.completion,
      value: branch.completion == null ? "—" : percentFormat.format(branch.completion / 100),
      note: branch.completionChange == null ? copy.completionNote
        : branch.completionChange === 0 ? copy.completionSame
        : fill(copy.completionChangeNote, { change: signedChange(locale, branch.completionChange) }),
    },
    { group: 3, label: copy.columns.totalCost, value: branch.totalCost == null ? "—" : currencyFormat.format(branch.totalCost), note: copy.totalCostNote },
    { group: 3, label: copy.columns.paid, value: branch.paid == null ? "—" : currencyFormat.format(branch.paid), note: copy.paidNote },
    { group: 3, label: copy.columns.remaining, value: branch.remaining == null ? "—" : currencyFormat.format(branch.remaining), note: copy.remainingNote },
    { group: 2, label: copy.columns.openCards, value: numberFormat.format(branch.openCards), note: copy.openCardsNote },
  ];

  return (
    <>
      <button type="button" className="back-link branch-detail-back" onClick={onBack}>
        <BackIcon />{copy.back}
      </button>
      <DashboardHeader
        title={tx(branch.name)}
        description={description}
        messages={messages}
        showControls={false}
        showHeaderImage={false}
        action={<span className="status tone-brand">{copy.allRegions}</span>}
      />
      {/* Eight figures: grouped into General / Fleet / Finance tabs on phones and tablets (all shown on desktop). */}
      {summaryTabs.control}
      <section {...summaryTabs.containerProps} className="stat-grid branch-detail-summary-grid" aria-label={copy.detailTitle}>
        {summary.map((item) => (
          <article className="stat-card" key={item.label} data-card-group={item.group}>
            <span className="stat-label">{item.label}</span>
            <strong className="stat-value">{item.value}</strong>
            <span className="stat-note">{item.note}</span>
          </article>
        ))}
      </section>
      {/* Reports (user request 2026-12-13): the completion trend beside the vehicle status pie, the dashboard layout. */}
      <section className="content-grid branch-detail-reports" aria-label={copy.reportsTitle}>
        <BranchCompletionTrend locale={locale} messages={messages} branch={branch} />
        <FleetStatusPanel
          locale={locale}
          messages={messages}
          title={copy.vehicleStatusTitle}
          description={copy.vehicleStatusDescription}
          values={vehicleStatusValues(branch)}
        />
      </section>
      <section className="branch-detail-grid" aria-label={copy.detailTitle}>
        <Card as="article" className="branch-detail-panel" headClassName="branch-team-head" title={copy.teamTitle} description={copy.teamDescription} actions={
          <div className="card-head-filters">
            <select className={`select${role ? " is-filtered" : ""}`} aria-label={copy.detailFilters.role} value={role} onChange={(event) => setRole(event.target.value as AssignableRole | "")}>
              <option value="">{copy.detailFilters.allRoles}</option>
              {ASSIGNABLE_ROLES.map((value) => <option key={value} value={value}>{assignCopy.roles[value]}</option>)}
            </select>
            {loaded?.canAssign ? (
              <button type="button" className="btn primary" onClick={() => { setAssigned(null); setAssigning(true); }} disabled={!loaded.team.some((member) => member.role !== null)} title={loaded.team.some((member) => member.role !== null) ? undefined : assignCopy.noEligible}>
                ＋ {assignCopy.assign}
              </button>
            ) : null}
          </div>}>{panelState(role && loaded?.team.length ? copy.detailFilters.noMembers : copy.teamEmpty, team.length > 0) ?? (
            <ul className="branch-entity-list">
              {team.map((member) => (
                <li key={member.id}>
                  <TeamMemberCard
                    branchId={branch.id}
                    locale={locale}
                    messages={messages}
                    member={member}
                    rating={(detail as BranchDetail).ratings[member.id] ?? null}
                    roleLabel={[
                      member.role ? assignCopy.roles[member.role] : null,
                      member.branchSupervisor ? copy.teamBranchSupervisor : member.vehicles > 0 ? copy.teamVehicleSupervisor : null,
                      member.vehicles > 0 ? fill(copy.teamVehicles, { count: format.number(member.vehicles) }) : null,
                    ].filter(Boolean).join(" · ")}
                  />
                </li>
              ))}
            </ul>
          )}{assigned ? <p className="notice tone-success branch-assign-done" role="status">{fill(assignCopy.form.done, { name: assigned })}</p> : null}</Card>
        <Card as="article" className="branch-detail-panel" title={copy.vehiclesTitle} description={copy.vehiclesDescription} headClassName="branch-team-head" actions={
          <div className="card-head-filters">
            <select className={`select${vehicleStatus ? " is-filtered" : ""}`} aria-label={copy.detailFilters.status} value={vehicleStatus} onChange={(event) => setVehicleStatus(event.target.value as VehicleStatus | "")}>
              <option value="">{copy.detailFilters.allStatuses}</option>
              {VEHICLE_STATUSES.map((value) => <option key={value} value={value}>{messages.fleet.vehicleStatuses[value]}</option>)}
            </select>
          </div>}>{panelState(vehicleStatus && loaded?.vehicles.length ? copy.detailFilters.noVehicles : copy.vehiclesEmpty, vehicles.length > 0) ?? (
            <ul className="branch-entity-list">
              {vehicles.map((vehicle) => (
                <li key={vehicle.id}>
                  <VehicleCard branchId={branch.id} locale={locale} messages={messages} vehicle={vehicle} />
                </li>
              ))}
            </ul>
          )}</Card>
      </section>
      {loaded?.canAssign ? (
        <Card className="branch-detail-panel branch-assignments-panel" titleId="branch-assignments-title" title={assignCopy.branch.title} description={assignCopy.branch.description} aria-labelledby="branch-assignments-title">{loaded.assignments === null ? (
            <div className="empty-state centered branch-detail-empty" role="alert">
              <strong>{copy.detailLoadError}</strong>
              <button type="button" className="btn" onClick={retry}>{copy.retry}</button>
            </div>
          ) : <><WaitingHere actions={["tasks.assign"]} of={(op) => (op.payload.args as { branchId?: unknown }[])[0]?.branchId === branch.id} /><BranchAssignmentsList tasks={loaded.assignments} locale={locale} messages={messages} /></>}</Card>
      ) : null}
      {loaded?.canAssign ? (
        <AssignTaskDialog
          open={assigning}
          branchId={branch.id}
          team={loaded.team}
          vehicles={loaded.vehicles}
          taskTypes={loaded.taskTypes}
          locale={locale}
          messages={messages}
          onClose={() => setAssigning(false)}
          onAssigned={(name) => { setAssigning(false); setAssigned(name); setAttempt((value) => value + 1); }}
        />
      ) : null}
    </>
  );
}

/**
 * The branch's vehicles by stored status. The three statuses are exclusive, so
 * "needs follow-up" is the rest; null when the status counts are unavailable.
 */
function vehicleStatusValues(branch: BranchDirectoryRow): readonly [number, number, number] | null {
  if (branch.operationalVehicles == null || branch.inMaintenanceVehicles == null) return null;
  const rest = Math.max(branch.vehicles - branch.operationalVehicles - branch.inMaintenanceVehicles, 0);
  return [branch.operationalVehicles, branch.inMaintenanceVehicles, rest];
}
