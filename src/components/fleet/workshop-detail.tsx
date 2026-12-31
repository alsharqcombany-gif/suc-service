"use client";

import { WaitingHere } from "@/components/offline/waiting-here";
import { isLater, nowOrLater } from "@/features/offline/client/later";
import Link from "next/link";
import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "@/components/offline/router";
import { cardCode } from "@/features/maintenance/model";
import { changeWorkshopActive, saveWorkshopRating } from "@/features/workshops/actions";
import { RATING_CRITERIA, WORKSHOP_RATING_MAX, ratingScore, type RatingCriterion } from "@/features/workshops/model";
import { StarRatingInput } from "@/components/fleet/star-rating-input";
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
import { Card } from "@/components/layout/card";
import { useContentText } from "@/components/i18n/content-text";

function workshopEditable(canEdit: boolean, view: FleetView): boolean {
  return canEdit && !view.readOnly;
}

type Props = Readonly<{ locale: Locale; messages: Messages; detail: WorkshopDetail; generatedAt: string; view?: FleetView }>;

export function WorkshopDetailView({ locale, messages, detail, generatedAt, view: viewProp = SUPERVISOR_VIEW }: Props) {
  const tx = useContentText();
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
      const result = await nowOrLater({ action: "workshops.rate", args: [workshop.id, rating], entityId: workshop.id, label: workshop.name }, () => saveWorkshopRating(workshop.id, rating)).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setError(copy.workshopErrors[result.error]);
      setError(null);
      if (isLater(result)) return;
      toast.show(text.ratingSaved);
      router.refresh();
    });
  }

  async function toggleActive() {
    const activate = workshop.status === "inactive";
    const label = activate ? text.activate : text.deactivate;
    const confirmed = await confirm({
      title: `${label}: ${tx(workshop.name)}`,
      message: activate ? text.activateConfirm : text.deactivateConfirm,
      confirmLabel: label,
      cancelLabel: copy.common.cancel,
      tone: activate ? "brand" : "danger",
      icon: activate ? <CheckIcon /> : <StopIcon />,
    });
    if (!confirmed) return;
    startTransition(async () => {
      const result = await nowOrLater({ action: "workshops.active", args: [workshop.id, activate], entityId: workshop.id, label: workshop.name }, () => changeWorkshopActive(workshop.id, activate)).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) return setError(copy.workshopErrors[result.error]);
      setError(null);
      if (isLater(result)) return;
      toast.show(copy.common.updatedToast);
      router.refresh();
    });
  }

  const info: [string, ReactNode][] = [
    [text.info.kind, copy.workshopKinds[workshop.kind]],
    [text.info.branch, tx(workshop.branchName) ?? "—"],
    [text.info.address, tx(workshop.address) ?? "—"],
    [text.info.contactName, workshop.contactName ?? "—"],
    [text.info.contactPhone, workshop.contactPhone ? <bdi dir="ltr" key="phone">{workshop.contactPhone}</bdi> : "—"],
    [text.info.since, format.date(workshop.createdAt)],
    [text.info.vehiclesServed, format.number(performance.vehiclesServed)],
    ...(view.showMoney ? [[text.info.averageCost, format.money(performance.averageCost)] as [string, string]] : []),
    [text.info.averageDuration, performance.averageDurationHours !== null ? fill(copy.common.hoursValue, { value: format.number(performance.averageDurationHours) }) : "—"],
    [text.info.geofence, workshop.hasGeofence ? text.geofenceSet : text.geofenceMissing],
    ...(workshop.technicians.length ? [[text.info.technicians, workshop.technicians.join("، ")] as [string, string]] : []),
    ...(workshop.notes ? [[text.info.notes, tx(workshop.notes)] as [string, string]] : []),
  ];

  return (
    <>
      <section className="page-heading fleet-detail-head" aria-labelledby="fleet-workshop-title">
        <div>
          <BackLink href={paths.workshops} label={text.back} backLabel={messages.common.back}><BackIcon /></BackLink>
          <h1 id="fleet-workshop-title">{tx(workshop.name)}</h1>
          <p>{[tx(workshop.address), tx(workshop.branchName)].filter(Boolean).join(" · ") || copy.workshopKinds[workshop.kind]}</p>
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
      <WaitingHere actions={["workshops.save", "workshops.active", "workshops.rate"]} of={(op) => op.entityId === workshop.id} />
      {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}

      <div className="fleet-detail-layout">
        <div className="fleet-detail-main">
          <Card compact title={text.infoTitle} description={text.infoDescription}><dl className="info-grid">
              {info.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
            </dl></Card>

          <Card compact title={text.cardsTitle} description={fill(text.cardsCount, { count: format.number(cards.length) })} actions={<Link className="text-link" href={paths.cards}>{text.allCards} ←</Link>}>{cards.length === 0 ? <p className="empty-state">{text.noCards}</p> : (
              <div className="table-scroll table-cards">
                <table>
                  <thead>
                    <tr>{cardColumns.map((label) => <th key={label} scope="col">{label}</th>)}</tr>
                  </thead>
                  <tbody>
                    {cards.map((card) => (
                      <tr key={card.id} className="is-clickable" onClick={() => router.push(paths.card(card.id))}>
                        <td><Link href={paths.card(card.id)} onClick={(event) => event.stopPropagation()}><strong>{cardCode(card.number)}</strong></Link></td>
                        <td data-label={cardColumns[1]}><span className="cell-primary"><strong>{card.plate}</strong><small>{tx(card.branchName)}</small></span></td>
                        <td data-label={cardColumns[2]}>{tx(faultTypeLabel(card.faultType, card.faultTypeNames, locale, copy.faultTypes))}</td>
                        <td data-label={cardColumns[3]}><span className={`status sm ${STAGE_TONE[card.stage]}`}>{copy.stages[card.stage]}</span></td>
                        <td data-label={cardColumns[4]}><span className={`status sm ${PRIORITY_TONE[card.priority]}`}>{copy.priorities[card.priority]}</span></td>
                        <td className="cell-muted" data-label={cardColumns[5]}>{format.ago(card.updatedAt, now)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}</Card>
        </div>

        <aside className="fleet-detail-side">
          {view.readOnly ? (
            <Card compact title={text.ratingTitle}><div className="fleet-panel-body fleet-rating">
                <div className="fleet-rating-total"><span>{text.average}</span><strong>{workshop.ratingAverage !== null ? `${format.number(workshop.ratingAverage)} / ${format.number(WORKSHOP_RATING_MAX)} · ${fill(copy.workshops.ratingCount, { count: format.number(workshop.ratingCount) })}` : copy.workshops.noRating}</strong></div>
              </div></Card>
          ) : <Card compact title={text.ratingTitle} description={text.ratingDescription}><div className="fleet-panel-body fleet-rating" data-unsaved={RATING_CRITERIA.some((criterion) => (rating[criterion] ?? null) !== (workshop.myRating?.[criterion] ?? null)) || undefined}>
              {RATING_CRITERIA.map((criterion) => (
                <div className="fleet-rating-row" key={criterion}>
                  <b id={`fleet-rate-${criterion}`}>{text.criteria[criterion]}</b>
                  <StarRatingInput
                    value={rating[criterion] ?? null}
                    labelledBy={`fleet-rate-${criterion}`}
                    max={WORKSHOP_RATING_MAX}
                    starLabel={(value) => fill(text.starLabel, { value, criterion: text.criteria[criterion] })}
                    onChange={(value) => { if (value !== null) setRating((current) => ({ ...current, [criterion]: value })); }}
                  />
                </div>
              ))}
              <div className="fleet-rating-total"><span>{text.overall}</span><strong>{myScore !== null ? `${format.number(myScore)} / ${format.number(WORKSHOP_RATING_MAX)}` : "—"}</strong></div>
              <div className="fleet-rating-total"><span>{text.average}</span><strong>{workshop.ratingAverage !== null ? `${format.number(workshop.ratingAverage)} / ${format.number(WORKSHOP_RATING_MAX)} · ${fill(copy.workshops.ratingCount, { count: format.number(workshop.ratingCount) })}` : copy.workshops.noRating}</strong></div>
              <button type="button" className="btn primary" onClick={saveRating} disabled={pending || !complete} aria-busy={pending || undefined}>{pending ? copy.common.saving : text.saveRating}</button>
            </div></Card>}

          <Card compact title={text.performanceTitle} description={text.performanceNote}><dl className="fleet-cost-list">
              <div><dt>{text.performance.open}</dt><dd>{format.number(performance.openCards)}</dd></div>
              <div><dt>{text.performance.closed}</dt><dd>{format.number(performance.closedCards)}</dd></div>
              {view.showMoney ? <>
                <div><dt>{text.performance.totalCost}</dt><dd>{format.money(performance.totalCost)}</dd></div>
                <div><dt>{text.performance.averageCost}</dt><dd>{format.money(performance.averageCost)}</dd></div>
              </> : null}
            </dl></Card>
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
