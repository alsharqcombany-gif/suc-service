"use client";

import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { changeCarWashStatus } from "@/features/car-washes/actions";
import { CAR_WASH_STATUSES, searchCarWashes, type CarWash } from "@/features/car-washes/model";
import type { CarWashesWorkspace as Data } from "@/features/car-washes/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { fill, formatters } from "@/components/fleet/format";
import { BanIcon, CheckIcon, EditIcon, PlusIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { CarWashFormDialog } from "./car-wash-form-dialog";

type Props = Readonly<{ locale: Locale; messages: Messages; data: Data; title: string }>;

export function CarWashesWorkspace({ locale, messages, data, title }: Props) {
  const copy = messages.carWashes;
  const router = useRouter();
  const toast = useToast();
  const format = formatters(locale);
  const [confirm, confirmNode] = useConfirm();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const [editing, setEditing] = useState<CarWash | null | undefined>(undefined);
  const [formKey, setFormKey] = useState(0);
  const [pending, startTransition] = useTransition();

  const list = useMemo(() => searchCarWashes(data.carWashes, query, status), [data.carWashes, query, status]);
  const active = data.carWashes.filter((item) => item.status === "active").length;
  const stats = [
    { label: copy.stats.total, value: data.carWashes.length },
    { label: copy.stats.active, value: active },
    { label: copy.stats.inactive, value: data.carWashes.length - active },
    { label: copy.stats.mine, value: data.carWashes.filter((item) => item.mine).length },
  ];

  function openForm(item: CarWash | null) {
    setFormKey((value) => value + 1);
    setEditing(item);
  }

  async function toggle(item: CarWash) {
    const activating = item.status === "inactive";
    const ok = await confirm({
      title: activating ? copy.confirm.activateTitle : copy.confirm.deactivateTitle,
      message: fill(activating ? copy.confirm.activateBody : copy.confirm.deactivateBody, { name: item.name }),
      confirmLabel: activating ? copy.confirm.confirmActivate : copy.confirm.confirmDeactivate,
      cancelLabel: copy.form.cancel,
      tone: activating ? "brand" : "danger",
      icon: activating ? <CheckIcon /> : <BanIcon />,
    });
    if (!ok) return;
    startTransition(async () => {
      const result = await changeCarWashStatus(item.id, activating);
      if (!result.ok) return toast.show(copy.errors[result.error]);
      toast.show(activating ? copy.confirm.activated : copy.confirm.deactivated);
      router.refresh();
    });
  }

  return (
    <>
      <DashboardHeader
        title={title}
        description={data.branchName ? `${copy.description} ${fill(copy.branchLine, { branch: data.branchName })}` : copy.description}
        messages={messages}
        showControls={false}
        showHeaderImage={false}
        action={<button type="button" className="btn primary" onClick={() => openForm(null)}><PlusIcon />{copy.add}</button>}
      />
      <section className="stat-grid fleet-stat-grid" aria-label={copy.title}>
        {stats.map((item) => (
          <article className="stat-card elevated" key={item.label}>
            <span className="stat-label">{item.label}</span>
            <strong className="stat-value">{format.number(item.value)}</strong>
          </article>
        ))}
      </section>

      <article className="panel span-all">
        <header className="panel-head fleet-register-head">
          <div className="panel-title">
            <h2>{copy.listTitle}</h2>
            <p aria-live="polite">{fill(copy.shown, { count: format.number(list.length) })}</p>
          </div>
          <div className="fleet-head-tools">
            <select className="select" aria-label={copy.statusFilter} value={status} onChange={(event) => setStatus(event.currentTarget.value)}>
              <option value="">{copy.statusFilter}: {copy.all}</option>
              {CAR_WASH_STATUSES.map((value) => <option key={value} value={value}>{copy.statuses[value]}</option>)}
            </select>
            <label className="search-control">
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></svg>
              <span className="sr-only">{copy.searchLabel}</span>
              <input type="search" value={query} placeholder={copy.searchPlaceholder} onChange={(event) => setQuery(event.currentTarget.value)} autoComplete="off" />
            </label>
          </div>
        </header>
        {data.carWashes.length === 0 ? (
          <div className="empty-state centered">
            <strong>{copy.emptyTitle}</strong>
            <p>{copy.emptyDescription}</p>
          </div>
        ) : list.length === 0 ? (
          <div className="empty-state centered"><strong>{copy.noMatches}</strong></div>
        ) : (
          <div className="card-grid">
            {list.map((item) => (
              <article className="entity-card car-wash-card" key={item.id} aria-labelledby={`car-wash-${item.id}`}>
                <div className="entity-card-title">
                  <span className="icon-tile tone-brand" aria-hidden="true">
                    <svg viewBox="0 0 24 24"><path d="M4 16h16l-1.6-5H5.6L4 16Z" /><path d="M5 16v3h2v-1.5h10V19h2v-3" /><path d="M8 7c0-1.2 1-2 1-3M12 7c0-1.2 1-2 1-3M16 7c0-1.2 1-2 1-3" /></svg>
                  </span>
                  <div>
                    <h2 id={`car-wash-${item.id}`}>{item.name}</h2>
                    {item.address ? <p>{item.address}</p> : null}
                  </div>
                  <span className="fleet-badges">
                    <span className={`status sm ${item.status === "active" ? "tone-success" : "tone-neutral"}`}>{copy.statuses[item.status]}</span>
                  </span>
                </div>
                <div className="entity-card-meta">
                  {item.contactName ? <span>{fill(copy.contact, { name: item.contactName })}</span> : null}
                  {item.contactPhone ? (
                    <span>{copy.phone}: <a href={`tel:${item.contactPhone.replace(/[^0-9+]/g, "")}`} dir="ltr" aria-label={fill(copy.call, { name: item.contactName ?? item.name })}>{item.contactPhone}</a></span>
                  ) : null}
                </div>
                {item.notes ? <p className="car-wash-notes">{item.notes}</p> : null}
                <div className="entity-card-footer">
                  <span className="cell-muted">{item.mine ? copy.addedByYou : fill(copy.addedBy, { name: item.createdByName })}</span>
                  {item.mine ? (
                    <span className="car-wash-actions">
                      <button type="button" className="btn secondary compact" onClick={() => openForm(item)} aria-label={fill(copy.editLabel, { name: item.name })} disabled={pending}><EditIcon />{copy.edit}</button>
                      <button
                        type="button"
                        className="btn secondary compact"
                        onClick={() => void toggle(item)}
                        aria-label={fill(item.status === "active" ? copy.deactivateLabel : copy.activateLabel, { name: item.name })}
                        disabled={pending}
                      >
                        {item.status === "active" ? <BanIcon /> : <CheckIcon />}{item.status === "active" ? copy.deactivate : copy.activate}
                      </button>
                    </span>
                  ) : null}
                </div>
              </article>
            ))}
          </div>
        )}
      </article>

      <CarWashFormDialog
        key={formKey}
        open={editing !== undefined}
        onClose={() => setEditing(undefined)}
        onSaved={(message) => {
          setEditing(undefined);
          toast.show(message);
          router.refresh();
        }}
        copy={copy}
        carWash={editing ?? undefined}
      />
      {confirmNode}
      {toast.node}
    </>
  );
}
