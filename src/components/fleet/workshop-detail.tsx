"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { cardCode } from "@/features/maintenance/model";
import { changeWorkshopActive, saveWorkshopRating } from "@/features/workshops/actions";
import { RATING_CRITERIA, ratingScore, type RatingCriterion } from "@/features/workshops/model";
import type { WorkshopDetail } from "@/features/workshops/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { fill, formatters } from "./format";
import { useConfirm } from "./confirm-dialog";
import { BackIcon, CheckIcon, EditIcon, StopIcon } from "./modal-icons";
import { useToast } from "./toast";
import { PRIORITY_TONE, STAGE_TONE, WORKSHOP_STATE_TONE } from "./tones";
import { WorkshopFormDialog } from "./workshop-form-dialog";
import { fleetPaths, SUPERVISOR_VIEW, type FleetView } from "./view";
import { faultTypeLabel } from "@/features/maintenance/fault-types";
import { useViewOnly } from "@/components/layout/view-only";
import { BackLink } from "@/components/layout/back-link";

function workshopEditable(canEdit: boolean, view: FleetView): boolean {
  return canEdit && !view.readOnly;
}

type Props = Readonly<{ locale: Locale; messages: Messages; detail: WorkshopDetail; generatedAt: string; view?: FleetView }>;

export function WorkshopDetailView({ locale, messages, detail, generatedAt, view: viewProp = SUPERVISOR_VIEW }: Props) {
  // Viewing another account: the read-only view (the server refuses writes there anyway).
  const viewOnly = useViewOnly();
  const view: FleetView = viewOnly ? { ...viewProp, readOnly: true } : viewProp;
  const paths = fleetPaths(locale, view);
  const canEdit = workshopEditable(detail.workshop.canEdit, view);
  const copy = messages.fleet;
  const text = copy.workshopDetail;
  // Column labels: table headers on wide screens, card labels on phones (same order as the cells).
  const cardColumns = Object.values(text.cardColumns);
  const router = useRouter();
  const toast = useToast();
  const format = formatters(locale);
  const now = Date.parse(generatedAt);
  const { workshop, cards, performance } = detail;
  const [editOpen, setEditOpen] = useState(false);
  const [editKey, setEditKey] = useState(0);
  const [rating, setRating] = useState<Partial<Record<RatingCriterion, number>>>(workshop.myRating ?? {});
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const [confirm, confirmNode] = useConfirm();
  const complete = RATING_CRITERIA.every((key) => rating[key]);
  const myScore = complete ? ratingScore(rating as Record<RatingCriterion, number>) : null;

  function saveRating() {
    startTransition(async () => {
      const result = await saveWorkshopRating(workshop.id, rating);
      if (!result.ok) return setError(copy.workshopErrors[result.error]);
      setError(null);
      toast.show(text.ratingSaved);
      router.refresh();
    });
  }

  async function toggleActive() {
    const activate = workshop.status === "inactive";
    const label = activate ? text.activate : text.deactivate;
    const confirmed = await confirm({
      title: `${label}: ${workshop.name}`,
      message: activate ? text.activateConfirm : text.deactivateConfirm,
      confirmLabel: label,
      cancelLabel: copy.common.cancel,
      tone: activate ? "brand" : "danger",
      icon: activate ? <CheckIcon /> : <StopIcon />,
    });
    if (!confirmed) return;
    startTransition(async () => {
      const result = await changeWorkshopActive(workshop.id, activate);
      if (!result.ok) return setError(copy.workshopErrors[result.error]);
      setError(null);
      toast.show(copy.common.updatedToast);
      router.refresh();
    });
  }

  const info: [string, string][] = [
    [text.info.kind, copy.workshopKinds[workshop.kind]],
    [text.info.branch, workshop.branchName ?? "—"],
    [text.info.address, workshop.address ?? "—"],
    [text.info.contactName, workshop.contactName ?? "—"],
    [text.info.contactPhone, workshop.contactPhone ?? "—"],
    [text.info.since, format.date(workshop.createdAt)],
    [text.info.vehiclesServed, format.number(performance.vehiclesServed)],
    ...(view.showMoney ? [[text.info.averageCost, format.money(performance.averageCost)] as [string, string]] : []),
    [text.info.averageDuration, performance.averageDurationHours !== null ? fill(copy.common.hoursValue, { value: format.number(performance.averageDurationHours) }) : "—"],
    [text.info.geofence, workshop.hasGeofence ? text.geofenceSet : text.geofenceMissing],
    ...(workshop.technicians.length ? [[text.info.technicians, workshop.technicians.join("، ")] as [string, string]] : []),
    ...(workshop.notes ? [[text.info.notes, workshop.notes] as [string, string]] : []),
  ];

  return (
    <>
      <section className="page-heading fleet-detail-head" aria-labelledby="fleet-workshop-title">
        <div>
          <BackLink href={paths.workshops} label={text.back} backLabel={messages.common.back}><BackIcon /></BackLink>
          <h1 id="fleet-workshop-title">{workshop.name}</h1>
          <p>{[workshop.address, workshop.branchName].filter(Boolean).join(" · ") || copy.workshopKinds[workshop.kind]}</p>
        </div>
        <div className="page-heading-actions">
          <span className={`status ${WORKSHOP_STATE_TONE[workshop.state]}`}>{copy.workshops.states[workshop.state]}</span>
          <span className="status no-dot tone-warning">★ {workshop.ratingAverage !== null ? format.number(workshop.ratingAverage) : "—"}</span>
          {canEdit ? (
            <>
              <button type="button" className="btn" onClick={() => { setEditKey((value) => value + 1); setEditOpen(true); }}><EditIcon />{text.edit}</button>
              <button type="button" className={`btn${workshop.status === "active" ? " danger" : ""}`} onClick={() => void toggleActive()} disabled={pending}>
                {workshop.status === "active" ? <><StopIcon />{text.deactivate}</> : <><CheckIcon />{text.activate}</>}
              </button>
            </>
          ) : null}
        </div>
      </section>
      {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}

      <div className="fleet-detail-layout">
        <div className="fleet-detail-main">
          <section className="panel">
            <header className="panel-head compact">
              <div className="panel-title"><h2>{text.infoTitle}</h2><p>{text.infoDescription}</p></div>
            </header>
            <dl className="info-grid">
              {info.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl>
          </section>

          <section className="panel">
            <header className="panel-head compact">
              <div className="panel-title"><h2>{text.cardsTitle}</h2><p>{fill(text.cardsCount, { count: format.number(cards.length) })}</p></div>
              <Link className="text-link" href={paths.cards}>{text.allCards} ←</Link>
            </header>
            {cards.length === 0 ? <p className="empty-state">{text.noCards}</p> : (
              <div className="table-scroll table-cards">
                <table>
                  <thead>
                    <tr>{cardColumns.map((label) => <th key={label} scope="col">{label}</th>)}</tr>
                  </thead>
                  <tbody>
                    {cards.map((card) => (
                      <tr key={card.id} className="is-clickable" onClick={() => router.push(paths.card(card.id))}>
                        <td><Link href={paths.card(card.id)} onClick={(event) => event.stopPropagation()}><strong>{cardCode(card.number)}</strong></Link></td>
                        <td data-label={cardColumns[1]}><span className="cell-primary"><strong>{card.plate}</strong><small>{card.branchName}</small></span></td>
                        <td data-label={cardColumns[2]}>{faultTypeLabel(card.faultType, card.faultTypeNames, locale, copy.faultTypes)}</td>
                        <td data-label={cardColumns[3]}><span className={`status sm ${STAGE_TONE[card.stage]}`}>{copy.stages[card.stage]}</span></td>
                        <td data-label={cardColumns[4]}><span className={`status sm ${PRIORITY_TONE[card.priority]}`}>{copy.priorities[card.priority]}</span></td>
                        <td className="cell-muted" data-label={cardColumns[5]}>{format.ago(card.updatedAt, now)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>

        <aside className="fleet-detail-side">
          {view.readOnly ? (
            <section className="panel">
              <header className="panel-head compact"><div className="panel-title"><h2>{text.ratingTitle}</h2></div></header>
              <div className="fleet-panel-body fleet-rating">
                <div className="fleet-rating-total"><span>{text.average}</span><strong>{workshop.ratingAverage !== null ? `${format.number(workshop.ratingAverage)} / 5 · ${fill(copy.workshops.ratingCount, { count: format.number(workshop.ratingCount) })}` : copy.workshops.noRating}</strong></div>
              </div>
            </section>
          ) : <section className="panel">
            <header className="panel-head compact">
              <div className="panel-title"><h2>{text.ratingTitle}</h2><p>{text.ratingDescription}</p></div>
            </header>
            <div className="fleet-panel-body fleet-rating">
              {RATING_CRITERIA.map((criterion) => (
                <div className="fleet-rating-row" key={criterion}>
                  <b id={`fleet-rate-${criterion}`}>{text.criteria[criterion]}</b>
                  <div className="fleet-stars" role="radiogroup" aria-labelledby={`fleet-rate-${criterion}`}>
                    {[1, 2, 3, 4, 5].map((value) => {
                      const selected = (rating[criterion] ?? 0) >= value;
                      return (
                        <button
                          key={value}
                          type="button"
                          role="radio"
                          aria-checked={rating[criterion] === value}
                          aria-label={fill(text.starLabel, { value, criterion: text.criteria[criterion] })}
                          className={selected ? "is-selected" : undefined}
                          onClick={() => setRating((current) => ({ ...current, [criterion]: value }))}
                        >{selected ? "★" : "☆"}</button>
                      );
                    })}
                  </div>
                </div>
              ))}
              <div className="fleet-rating-total"><span>{text.overall}</span><strong>{myScore !== null ? `${format.number(myScore)} / 5` : "—"}</strong></div>
              <div className="fleet-rating-total"><span>{text.average}</span><strong>{workshop.ratingAverage !== null ? `${format.number(workshop.ratingAverage)} / 5 · ${fill(copy.workshops.ratingCount, { count: format.number(workshop.ratingCount) })}` : copy.workshops.noRating}</strong></div>
              <button type="button" className="btn primary" onClick={saveRating} disabled={pending || !complete} aria-busy={pending || undefined}>{pending ? copy.common.saving : text.saveRating}</button>
            </div>
          </section>}

          <section className="panel">
            <header className="panel-head compact"><div className="panel-title"><h2>{text.performanceTitle}</h2><p>{text.performanceNote}</p></div></header>
            <dl className="fleet-cost-list">
              <div><dt>{text.performance.open}</dt><dd>{format.number(performance.openCards)}</dd></div>
              <div><dt>{text.performance.closed}</dt><dd>{format.number(performance.closedCards)}</dd></div>
              {view.showMoney ? <>
                <div><dt>{text.performance.totalCost}</dt><dd>{format.money(performance.totalCost)}</dd></div>
                <div><dt>{text.performance.averageCost}</dt><dd>{format.money(performance.averageCost)}</dd></div>
              </> : null}
            </dl>
          </section>
        </aside>
      </div>

      {canEdit ? (
        <WorkshopFormDialog
          key={editKey}
          open={editOpen}
          onClose={() => setEditOpen(false)}
          onSaved={(message) => { setEditOpen(false); toast.show(message); router.refresh(); }}
          copy={copy}
          branches={detail.branches}
          workshop={workshop}
        />
      ) : null}
      {confirmNode}
      {toast.node}
    </>
  );
}
