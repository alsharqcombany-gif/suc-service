"use client";

import { WaitingHere } from "@/components/offline/waiting-here";
import Link from "next/link";
import { useMemo, useState } from "react";
import { useRouter } from "@/components/offline/router";
import { searchWorkshops, WORKSHOP_KINDS, type WorkshopState } from "@/features/workshops/model";
import type { WorkshopsWorkspace as WorkshopsData } from "@/features/workshops/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { fill, formatters } from "./format";
import { PlusIcon } from "./modal-icons";
import { useToast } from "./toast";
import { WORKSHOP_STATE_TONE } from "./tones";
import { WorkshopFormDialog } from "./workshop-form-dialog";
import { fleetPaths, SUPERVISOR_VIEW, type FleetView } from "./view";
import { useViewOnly } from "@/components/layout/view-only";
import { Card } from "@/components/layout/card";
import { LoadMoreButton, useLoadMore } from "@/components/layout/load-more";
import { useContentText } from "@/components/i18n/content-text";

/** Workshop cards per batch: four rows of the three-column grid. */
const WORKSHOP_BATCH = 12;

type Props = Readonly<{ locale: Locale; messages: Messages; data: WorkshopsData; view?: FleetView; title?: string; description?: string }>;

const STATES: WorkshopState[] = ["active", "late", "inactive"];

export function WorkshopsWorkspace({ locale, messages, data, view: viewProp = SUPERVISOR_VIEW, title, description }: Props) {
  const tx = useContentText();
  // Viewing another account: the read-only view (the server refuses writes there anyway).
  const viewOnly = useViewOnly();
  const view: FleetView = viewOnly ? { ...viewProp, readOnly: true } : viewProp;
  const paths = fleetPaths(locale, view);
  const copy = messages.fleet;
  const text = copy.workshops;
  const router = useRouter();
  const toast = useToast();
  const format = formatters(locale);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [state, setState] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);

  const list = useMemo(() => searchWorkshops(data.workshops, query, kind, state, tx), [data.workshops, query, kind, state, tx]);
  const page = useLoadMore(list, WORKSHOP_BATCH, `${query}|${kind}|${state}`);
  const active = data.workshops.filter((workshop) => workshop.status === "active");
  const ratedAverages = data.workshops.map((workshop) => workshop.ratingAverage).filter((value): value is number => value !== null);
  const overall = ratedAverages.length ? Math.round((ratedAverages.reduce((sum, value) => sum + value, 0) / ratedAverages.length) * 10) / 10 : null;
  const stats = [
    { label: text.stats.internal, value: format.number(active.filter((workshop) => workshop.kind === "internal").length), note: text.stats.internalNote },
    { label: text.stats.external, value: format.number(active.filter((workshop) => workshop.kind === "external").length), note: text.stats.externalNote },
    { label: text.stats.vehicles, value: format.number(data.workshops.reduce((sum, workshop) => sum + workshop.vehiclesAtWorkshop, 0)), note: text.stats.vehiclesNote },
    { label: text.stats.rating, value: overall !== null ? format.number(overall) : "—", note: text.stats.ratingNote },
  ];

  return (
    <>
      <DashboardHeader
        title={title ?? text.title}
        description={description ?? text.description}
        messages={messages}
        showControls={false}
        showHeaderImage={false}
        action={view.readOnly ? undefined : <button type="button" className="btn primary" onClick={() => { setFormKey((value) => value + 1); setFormOpen(true); }}><PlusIcon />{text.newWorkshop}</button>}
      />
      <section className="stat-grid fleet-stat-grid" aria-label={text.title}>
        {stats.map((item) => (
          <article className="stat-card elevated" key={item.label}>
            <span className="stat-label">{item.label}</span>
            <strong className="stat-value">{item.value}</strong>
            <span className="stat-note">{item.note}</span>
          </article>
        ))}
      </section>

      <Card as="article" kind="page" span headClassName="fleet-register-head" title={text.listTitle} description={fill(text.shown, { count: format.number(list.length) })} descriptionLive actions={<div className="fleet-head-tools">
            <select className="select" aria-label={text.kindFilter} value={kind} onChange={(event) => setKind(event.currentTarget.value)}>
              <option value="">{text.kindFilter}: {copy.common.all}</option>
              {WORKSHOP_KINDS.map((value) => <option key={value} value={value}>{copy.workshopKinds[value]}</option>)}
            </select>
            <select className="select" aria-label={text.stateFilter} value={state} onChange={(event) => setState(event.currentTarget.value)}>
              <option value="">{text.stateFilter}: {copy.common.all}</option>
              {STATES.map((value) => <option key={value} value={value}>{text.states[value]}</option>)}
            </select>
            <label className="search-control">
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></svg>
              <span className="sr-only">{text.searchLabel}</span>
              <input type="search" value={query} placeholder={text.searchPlaceholder} onChange={(event) => setQuery(event.currentTarget.value)} autoComplete="off" />
            </label>
          </div>}><WaitingHere actions={["workshops.save"]} />{data.workshops.length === 0 ? (
          <div className="empty-state centered">
            <strong>{text.emptyTitle}</strong>
            <p>{text.emptyDescription}</p>
          </div>
        ) : list.length === 0 ? (
          <div className="empty-state centered"><strong>{text.noMatches}</strong></div>
        ) : (
          <>
          <div className="card-grid" id="workshop-cards">
            {page.visible.map((workshop) => (
              <article className="entity-card" key={workshop.id}>
                <Link className="entity-card-link" href={paths.workshop(workshop.id)}>
                <div className="entity-card-title">
                  <span className="icon-tile tone-brand" aria-hidden="true">
                    <svg viewBox="0 0 24 24"><path d="M3 10h18v10H3zM5 10l2-6h10l2 6M7 14h3M14 14h3M7 20v2M17 20v2" /></svg>
                  </span>
                  <div>
                    <h2>{tx(workshop.name)}</h2>
                    <p>{[tx(workshop.branchName), tx(workshop.address)].filter(Boolean).join(" · ") || copy.workshopKinds[workshop.kind]}</p>
                  </div>
                  <span className="fleet-badges">
                    {workshop.kind === "internal" ? <span className="status sm no-dot tone-violet">{text.ownedBadge}</span> : null}
                    <span className={`status sm ${WORKSHOP_STATE_TONE[workshop.state]}`}>{text.states[workshop.state]}</span>
                  </span>
                </div>
                <div className="entity-card-meta">
                  <span>{workshop.contactName ? fill(text.contact, { name: workshop.contactName }) : copy.workshopKinds[workshop.kind]}</span>
                  <span>{workshop.ratingAverage !== null ? `★ ${format.number(workshop.ratingAverage)} · ${fill(text.ratingCount, { count: format.number(workshop.ratingCount) })}` : text.noRating}</span>
                </div>
                <div className="entity-card-footer">
                  <div className="entity-card-metrics">
                    <span>{text.openCards}<b>{format.number(workshop.openCards)}</b></span>
                    <span>{text.vehiclesAtWorkshop}<b>{format.number(workshop.vehiclesAtWorkshop)}</b></span>
                  </div>
                  <span className="entity-card-open" aria-hidden="true">{text.open} ←</span>
                </div>
                </Link>
              </article>
            ))}
          </div>
          {page.hasMore ? <LoadMoreButton messages={messages} onClick={page.more} shown={format.number(page.visible.length)} total={format.number(page.total)} controls="workshop-cards" /> : null}
          </>
        )}</Card>

      {view.readOnly ? null : <WorkshopFormDialog
        key={formKey}
        open={formOpen}
        onClose={() => setFormOpen(false)}
        onSaved={(message, id) => {
          setFormOpen(false);
          toast.show(message);
          router.push(paths.workshop(id));
        }}
        copy={copy}
        branches={data.branches}
      />}
      {toast.node}
    </>
  );
}
