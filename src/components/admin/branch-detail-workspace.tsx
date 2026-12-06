import { DashboardHeader } from "@/components/layout/dashboard-header";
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
          <div className="empty-state centered branch-detail-empty">
            <strong>{copy.teamEmpty}</strong>
          </div>
        </article>
        <article className="panel branch-detail-panel">
          <header className="panel-head">
            <div className="panel-title">
              <h2>{copy.vehiclesTitle}</h2>
              <p>{copy.vehiclesDescription}</p>
            </div>
          </header>
          <div className="empty-state centered branch-detail-empty">
            <strong>{copy.vehiclesEmpty}</strong>
          </div>
        </article>
      </section>
    </>
  );
}
