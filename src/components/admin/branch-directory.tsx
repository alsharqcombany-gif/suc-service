"use client";

import { inBothLanguages } from "@/features/translation/model";
import { useMemo, useState, type ChangeEvent, type CSSProperties } from "react";
import type { BranchDirectoryRow } from "@/data/branch-directory";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useBranchDirectory } from "./branch-directory-workspace";
import { useCardTabs } from "@/components/layout/card-tabs";
import { CompletionChange } from "./branch-completion-trend";
import { Card } from "@/components/layout/card";
import { useContentText } from "@/components/i18n/content-text";

type Props = Readonly<{ locale: Locale; messages: Messages }>;

export function BranchDirectory({ locale, messages }: Props) {
  const tx = useContentText();
  const [query, setQuery] = useState("");
  const copy = messages.branchDirectory;
  const { rows: branchRows, openBranchPage, statusError } = useBranchDirectory();
  const emptyColumnLabels = [copy.columns.name, copy.columns.region, copy.columns.supervisor, copy.columns.workers, copy.columns.vehicles, copy.columns.operationalVehicles, copy.columns.inMaintenanceVehicles, copy.columns.delayedVehicles, copy.columns.openCards, copy.columns.workshop, copy.columns.completion, copy.columns.totalCost, copy.columns.paid, copy.columns.remaining, copy.columns.actions];
  const numberFormat = new Intl.NumberFormat(locale);
  const percentFormat = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  const currencyFormat = new Intl.NumberFormat(locale, { style: "currency", currency: "SAR", maximumFractionDigits: 0 });
  const formats = { number: numberFormat, percent: percentFormat, currency: currencyFormat };
  const hasBranches = branchRows.length > 0;

  const summaryCards = [
    { label: copy.cards.branches, value: hasBranches ? numberFormat.format(branchRows.length) : "—", note: copy.cards.branchesNote },
    { label: copy.cards.vehicles, value: hasBranches ? numberFormat.format(branchRows.reduce((total, branch) => total + branch.vehicles, 0)) : "—", note: copy.cards.vehiclesNote },
    { label: copy.cards.openCards, value: hasBranches ? numberFormat.format(branchRows.reduce((total, branch) => total + branch.openCards, 0)) : "—", note: copy.cards.openCardsNote },
    { label: copy.cards.attentionBranches, value: hasBranches ? numberFormat.format(branchRows.filter((branch) => branch.status === "attention").length) : "—", note: copy.cards.attentionBranchesNote },
  ];
  const rows = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase(locale);
    if (!normalizedQuery) return branchRows;

    return branchRows.filter((branch) => {
      const searchable = [
        inBothLanguages(branch.name, tx),
        branch.supervisor,
        inBothLanguages(branch.workshop, tx),
        copy.states[branch.status],
      ].join(" ").toLocaleLowerCase(locale);

      return searchable.includes(normalizedQuery);
    });
  }, [branchRows, copy.states, locale, query, tx]);

  function handleSearch(event: ChangeEvent<HTMLInputElement>) {
    setQuery(event.currentTarget.value);
  }

  return (
    <>
      <section className="stat-grid branch-summary-grid" aria-label={copy.summaryLabel}>
        {summaryCards.map((card) => (
          <article className="stat-card" key={card.label}>
            <span className="stat-label">{card.label}</span>
            <strong className="stat-value">{card.value}</strong>
            <span className="stat-note">{card.note}</span>
          </article>
        ))}
      </section>
      <Card as="article" kind="page" span className="branch-directory-panel" headClassName="branch-directory-head"
        title={copy.listTitle}
        description={copy.listDescription}
        titleMeta={<small className="branch-result-count">{hasBranches ? `${numberFormat.format(rows.length)} ${copy.resultCount}` : "—"}</small>}
        actions={(
          <label className="search-control branch-directory-search">
            <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></svg>
            <span className="sr-only">{copy.searchLabel}</span>
            <input type="search" value={query} onChange={handleSearch} placeholder={copy.searchPlaceholder} aria-label={copy.searchLabel} />
          </label>
        )}>{statusError ? <p className="notice tone-danger branch-create-error" role="alert">{copy.formErrors[statusError]}</p> : null}{rows.length === 0 && hasBranches ? (
          <div className="empty-state centered branch-empty-state">
            <strong>{copy.emptyTitle}</strong>
            <p>{copy.emptyDescription}</p>
          </div>
        ) : (
          <div className="table-scroll table-cards">
            <table className="branch-directory-table" style={{ "--table-min-width": "0px", "--table-min-width-mobile": "0px" } as CSSProperties}>
              <colgroup>
                {["11%", "5%", "12%", "4%", "4%", "5%", "5%", "4%", "6%", "7%", "7%", "7%", "6%", "6%", "11%"].map((width, index) => <col key={index} style={{ width }} />)}
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">{copy.columns.name}</th>
                  <th scope="col">{copy.columns.region}</th>
                  <th scope="col">{copy.columns.supervisor}</th>
                  <th scope="col">{copy.columns.workers}</th>
                  <th scope="col">{copy.columns.vehicles}</th>
                  <th scope="col">{copy.columns.operationalVehicles}</th>
                  <th scope="col">{copy.columns.inMaintenanceVehicles}</th>
                  <th scope="col">{copy.columns.delayedVehicles}</th>
                  <th scope="col">{copy.columns.openCards}</th>
                  <th scope="col">{copy.columns.workshop}</th>
                  <th scope="col">{copy.columns.completion}</th>
                  <th scope="col">{copy.columns.totalCost}</th>
                  <th scope="col">{copy.columns.paid}</th>
                  <th scope="col">{copy.columns.remaining}</th>
                  <th scope="col">{copy.columns.actions}</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 ? (
                  <tr aria-label={copy.emptyTitle}>
                    {emptyColumnLabels.map((label) => <td key={label} data-label={label}>—</td>)}
                  </tr>
                ) : rows.map((branch) => (
                  <BranchRow key={branch.id} branch={branch} locale={locale} messages={messages} formats={formats} onOpen={openBranchPage} />
                ))}
              </tbody>
            </table>
          </div>
        )}</Card>
    </>
  );
}

type Formats = Readonly<{ number: Intl.NumberFormat; percent: Intl.NumberFormat; currency: Intl.NumberFormat }>;

/** One branch: a table row on desktop, a card with Overview / Fleet / Finance tabs on phones and tablets. */
function BranchRow({ branch, locale, messages, formats, onOpen }: Readonly<{ branch: BranchDirectoryRow; locale: Locale; messages: Messages; formats: Formats; onOpen: (branch: BranchDirectoryRow) => void }>) {
  const tx = useContentText();
  const copy = messages.branchDirectory;
  const tabs = useCardTabs(`${copy.cardTabs.label}: ${tx(branch.name)}`, [copy.cardTabs.overview, copy.cardTabs.fleet, copy.cardTabs.finance]);
  const count = (value: number | null | undefined) => value == null ? "—" : formats.number.format(value);
  const money = (value: number | null | undefined) => value == null ? "—" : formats.currency.format(value);

  return (
    <tr
      {...tabs.containerProps}
      className={`branch-clickable-row${branch.status === "inactive" ? " is-inactive" : ""}`}
      onClick={(event) => {
        if (event.target instanceof Element && event.target.closest("button, a, input, select")) return;
        onOpen(branch);
      }}
    >
      <td className="cell-primary" data-label={copy.columns.name}>
        <button type="button" className="branch-name-link" onClick={() => onOpen(branch)}>{tx(branch.name)}</button>
        {branch.status === "inactive" ? <span className="sr-only">{copy.states.inactive}</span> : null}
      </td>
      {tabs.cell}
      <td data-card-group="1" data-label={copy.columns.region}>{copy.allRegions}</td>
      <td data-card-group="1" data-label={copy.columns.supervisor}>{branch.supervisor}</td>
      <td className="num" data-card-group="2" data-label={copy.columns.workers}>{count(branch.workers)}</td>
      <td className="num" data-card-group="2" data-label={copy.columns.vehicles}>{formats.number.format(branch.vehicles)}</td>
      <td className="num" data-card-group="2" data-label={copy.columns.operationalVehicles}>{count(branch.operationalVehicles)}</td>
      <td className="num" data-card-group="2" data-label={copy.columns.inMaintenanceVehicles}>{count(branch.inMaintenanceVehicles)}</td>
      <td className="num" data-card-group="2" data-label={copy.columns.delayedVehicles}>{count(branch.delayedVehicles)}</td>
      <td className="num" data-card-group="2" data-label={copy.columns.openCards}>{formats.number.format(branch.openCards)}</td>
      <td data-card-group="1" data-label={copy.columns.workshop}>{tx(branch.workshop)}</td>
      <td className="num" data-card-group="1" data-label={copy.columns.completion}>{branch.completion == null ? "—" : <span className="branch-completion"><span>{formats.percent.format(branch.completion / 100)}</span><CompletionChange locale={locale} messages={messages} branch={branch} /></span>}</td>
      <td className="num" data-card-group="3" data-label={copy.columns.totalCost}>{money(branch.totalCost)}</td>
      <td className="num" data-card-group="3" data-label={copy.columns.paid}>{money(branch.paid)}</td>
      <td className="num" data-card-group="3" data-label={copy.columns.remaining}>{money(branch.remaining)}</td>
      <td className="branch-row-actions cell-wide" data-label={copy.columns.actions}>
        <span className="sr-only">{copy.columns.actions}</span>
        <BranchRowActions branch={branch} />
      </td>
    </tr>
  );
}

function BranchRowActions({ branch }: Readonly<{ branch: BranchDirectoryRow }>) {
  const tx = useContentText();
  const { messages, openEditDialog, toggleBranchActive, removeBranch, statusPending } = useBranchDirectory();
  const copy = messages.branchDirectory;
  const inactive = branch.status === "inactive";

  return (
    <div className="branch-row-action-buttons">
      <button className="btn compact branch-icon-action" type="button" title={copy.editAction} aria-label={`${copy.editBranch}: ${tx(branch.name)}`} onClick={() => openEditDialog(branch)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 5 4 4M4 20l4.2-.8L19 8.4a2.1 2.1 0 0 0-3-3L5.2 16.2 4 20Z" /></svg>
      </button>
      {inactive ? (
        <button className="btn compact branch-icon-action" type="button" title={copy.activateAction} disabled={statusPending} aria-busy={statusPending || undefined} aria-label={`${copy.activateBranch}: ${tx(branch.name)}`} onClick={() => void toggleBranchActive(branch)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v9M6.3 7.3a8 8 0 1 0 11.4 0" /></svg>
        </button>
      ) : (
        <button className="btn compact danger branch-icon-action" type="button" title={copy.deactivateAction} disabled={statusPending} aria-busy={statusPending || undefined} aria-label={`${copy.deactivateBranch}: ${tx(branch.name)}`} onClick={() => void toggleBranchActive(branch)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v9M6.3 7.3a8 8 0 1 0 11.4 0" /></svg>
        </button>
      )}
      <button className="btn compact branch-icon-action branch-delete-action" type="button" title={copy.deleteAction} disabled={statusPending} aria-busy={statusPending || undefined} aria-label={`${copy.deleteBranch}: ${tx(branch.name)}`} onClick={() => void removeBranch(branch)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>
      </button>
    </div>
  );
}
