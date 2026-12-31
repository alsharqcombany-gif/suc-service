"use client";

import { VoiceNote } from "@/components/media/voice-note";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "@/components/offline/router";
import { linkFaultReportCard } from "@/features/faults/actions";
import { faultCategoryName, type FaultReport } from "@/features/faults/model";
import type { FaultCategory } from "@/features/maintenance/fault-types";
import type { CardVehicleChoice, CenterOption } from "@/features/maintenance/server";
import { taskTypeName } from "@/features/work/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { Card } from "@/components/layout/card";
import { RecordGrid, RecordTile } from "@/components/layout/record-tile";
import { MetaIcons } from "@/components/excellence/task-type-icons";
import { useViewOnly } from "@/components/layout/view-only";
import { PhotoPreview } from "@/components/media/photo-preview";
import { CardFormDialog } from "./card-form-dialog";
import { fill, formatters } from "./format";
import { FleetModal, ModalActions } from "./modal";
import { CheckIcon, PlusIcon, WarningIcon, WrenchIcon } from "./modal-icons";
import { useToast } from "./toast";
import { useContentText } from "@/components/i18n/content-text";

/**
 * «بلاغات الأعطال» on the Maintenance Supervisor's maintenance cards page (user request 2026-12-22): vehicles
 * Workers handed over with "Fault detected" that have no maintenance card yet, critical first. Each opens its
 * details (category, reason, photos, recording) and "Open a maintenance card" with the vehicle and reason
 * filled in; when the vehicle already has an open card the report is linked to that card instead. A notification
 * opens its report here (`?fault=`), even one already handled (`focused`).
 */
export function FaultReportsPanel({ locale, messages, reports, focused, vehicles, centers, faultTypes }: Readonly<{
  locale: Locale;
  messages: Messages;
  /** Open reports in scope; null = failed to load. */
  reports: FaultReport[] | null;
  /** The report a link asked for (`?fault=`), if in scope. */
  focused: FaultReport | null;
  vehicles: readonly CardVehicleChoice[];
  centers: readonly CenterOption[];
  faultTypes: readonly FaultCategory[];
}>) {
  const tx = useContentText();
  const copy = messages.faults;
  const text = copy.supervisor;
  const router = useRouter();
  const toast = useToast();
  const format = formatters(locale);
  const viewOnly = useViewOnly();
  const [shown, setShown] = useState<FaultReport | null>(focused);
  const [creating, setCreating] = useState<FaultReport | null>(null);
  const [formKey, setFormKey] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const opened = useRef(false);
  // A link opens its report once; refreshing the list afterwards does not open it again.
  useEffect(() => {
    if (focused && !opened.current) {
      opened.current = true;
      setShown(focused);
    }
  }, [focused]);

  const list = reports ?? [];
  if (reports !== null && list.length === 0 && !shown) return toast.node;

  const taskOf = (report: FaultReport) => report.taskType ? tx(taskTypeName(report.taskType, report.taskTypeNames, locale, messages.monitor.taskTypes)) : null;

  function link(report: FaultReport, cardId: string, message: string) {
    startTransition(async () => {
      const result = await linkFaultReportCard(report.id, cardId).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) {
        setError(cardId === report.openCard?.id ? copy.errors[result.error] : text.linkFailed);
        return;
      }
      setError(null);
      setShown(null);
      toast.show(message);
      router.refresh();
    });
  }

  function openCard(report: FaultReport) {
    setError(null);
    setShown(null);
    setFormKey((value) => value + 1);
    setCreating(report);
  }

  const action = (report: FaultReport) => report.cardId || viewOnly ? null : report.openCard ? (
    <button className="btn sm primary" type="button" onClick={() => link(report, report.openCard!.id, text.linked)} disabled={pending}><WrenchIcon />{fill(text.linkCard, { number: format.number(report.openCard.number) })}</button>
  ) : (
    <button className="btn sm primary" type="button" onClick={() => openCard(report)} disabled={pending}><PlusIcon />{text.openCard}</button>
  );

  return (
    <>
      {reports === null || list.length > 0 ? (
        <Card as="section" kind="list" span className="fault-reports" titleId="fault-reports-title" title={text.title} description={text.description}
          lead={<span className="icon-tile lg tone-danger" aria-hidden="true"><WarningIcon /></span>}>
          {reports === null ? <p className="notice tone-warning" role="status">{text.loadError}</p> : (
            <RecordGrid label={text.title}>
              {list.map((report) => (
                <RecordTile
                  key={report.id}
                  icon={<WarningIcon />}
                  title={<>{report.plate ?? "—"} · {tx(faultCategoryName(report.categoryNames, locale))}</>}
                  badges={<>
                    <span className={`status sm no-dot ${report.level === "critical" ? "tone-danger" : "tone-neutral"}`}>{copy.levels[report.level]}</span>
                    {report.transferred ? <span className="status sm no-dot tone-warning">{text.transferred}</span> : null}
                  </>}
                  meta={[
                    { key: "reason", icon: MetaIcons.method, text: tx(report.description) ?? text.voice },
                    { key: "who", icon: MetaIcons.branch, text: [fill(text.reporter, { name: report.reporter }), taskOf(report) ? fill(text.task, { task: taskOf(report)! }) : null, tx(report.branch)].filter(Boolean).join(" · ") },
                    { key: "when", icon: MetaIcons.time, text: `${format.dateTime(report.createdAt)}${report.photoCount > 0 ? ` · ${text.photos}: ${format.number(report.photoCount)}` : ""}` },
                  ]}
                  actions={<>
                    <button className="btn sm secondary" type="button" onClick={() => { setError(null); setShown(report); }}>{text.details}</button>
                    {action(report)}
                  </>}
                />
              ))}
            </RecordGrid>
          )}
        </Card>
      ) : null}

      <FleetModal
        open={shown !== null}
        onClose={() => { if (!pending) setShown(null); }}
        titleId="fault-report-title"
        title={fill(text.detailTitle, { plate: shown?.plate ?? "—" })}
        description={shown ? `${tx(faultCategoryName(shown.categoryNames, locale))} · ${copy.levels[shown.level]}` : undefined}
        wide
        busy={pending}
        icon={<WarningIcon />}
        tone={shown?.level === "critical" ? "danger" : "brand"}
      >
        {shown ? (
          <div className="fault-report-detail">
            <dl className="fault-report-facts">
              <div><dt>{text.reportedAt}</dt><dd>{format.dateTime(shown.createdAt)}</dd></div>
              <div><dt>{text.reporterLabel}</dt><dd>{shown.reporter}</dd></div>
              {taskOf(shown) ? <div><dt>{text.taskLabel}</dt><dd>{taskOf(shown)} · {shown.transferred ? text.transferred : text.continued}</dd></div> : null}
              {shown.branch ? <div><dt>{messages.fleet.cardForm.branch}</dt><dd>{tx(shown.branch)}</dd></div> : null}
            </dl>
            {shown.description ? (
              <section className="field">
                <span className="field-label">{text.reason}</span>
                <p className="fault-report-reason" dir="auto">{tx(shown.description)}</p>
              </section>
            ) : null}
            {shown.voiceUrl || shown.voiceGone ? (
              <section className="field">
                <span className="field-label">{shown.description ? text.voice : text.reason}</span>
                <VoiceNote url={shown.voiceUrl} gone={shown.voiceGone} label={text.voice} messages={messages} />
              </section>
            ) : null}
            <section className="field">
              <span className="field-label">{text.photos}</span>
              {shown.photoUrls.length > 0 ? (
                <div className="work-photo-grid" role="group" aria-label={text.photos}>
                  {shown.photoUrls.map((src, index) => (
                    <PhotoPreview key={src} messages={messages} photos={shown.photoUrls.map((each, at) => ({ src: each, alt: `${text.photos} ${at + 1}` }))} index={index} />
                  ))}
                </div>
              ) : <p className="field-hint">{shown.photoCount > 0 ? messages.communicationsPage.fileExpired : text.noPhotos}</p>}
            </section>
            {shown.unassigned ? <p className="notice tone-warning" role="note">{text.unassigned}</p> : null}
            {!shown.cardId && shown.openCard ? <p className="notice" role="note">{text.linkHint}</p> : null}
            {error ? <p className="notice tone-danger" role="alert">{error}</p> : null}
            <ModalActions>
              {shown.cardId
                ? <Link className="btn primary" href={`/maintenance-cards/${shown.cardId}`}><WrenchIcon />{fill(text.cardLinked, { number: format.number(shown.cardNumber ?? 0) })}</Link>
                : action(shown)}
              <button className="btn secondary" type="button" onClick={() => setShown(null)} disabled={pending}><CheckIcon />{text.close}</button>
            </ModalActions>
          </div>
        ) : null}
      </FleetModal>

      {creating ? (
        <CardFormDialog
          key={formKey}
          open
          onClose={() => setCreating(null)}
          onSaved={(message, cardId) => {
            const report = creating;
            setCreating(null);
            toast.show(message);
            if (cardId) link(report, cardId, message);
          }}
          copy={messages.fleet}
          messages={messages}
          vehicles={vehicles}
          centers={centers}
          faultTypes={faultTypes}
          locale={locale}
          prefill={{ plate: creating.plate, description: creating.description ?? "" }}
        />
      ) : null}
      {toast.node}
    </>
  );
}
