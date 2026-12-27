"use client";

import Link from "next/link";
import { useId, useState, useTransition, type ReactNode } from "react";
import { fill, formatters, toLocalInput } from "@/components/fleet/format";
import { actOnDelayAction, decideCardExtension, requestCardExtension, type DelayActionResult } from "@/features/delays/actions";
import { EXTENSION_REASONS, type Delay, type DelayEvent, type DelayLevel, type ExtensionReason, type ExtensionRequest } from "@/features/delays/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { Card } from "@/components/layout/card";
import { useContentText } from "@/components/i18n/content-text";
import { useOffline } from "@/components/offline/offline-provider";
import { useRecord, useRefresh } from "@/components/offline/use-local";
import { isUnsent } from "@/features/offline/model";

/** What the card page loaded (see `loadCardDelays`); null when it could not be read. */
export type CardDelayData = Readonly<{
  open: Delay | null;
  delays: readonly Readonly<{ delay: Delay; events: readonly DelayEvent[] }>[];
  extensions: readonly ExtensionRequest[];
  originalDueAt: string | null;
}>;

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  cardId: string;
  /** The card is not closed. */
  cardOpen: boolean;
  dueAt: string | null;
  data: CardDelayData | null;
  viewerId: string;
  /** What this reader may do; the server checks each action again. */
  can: Readonly<{ requestExtension: boolean; decide: boolean; override: boolean; acknowledge: boolean; note: boolean }>;
  /**
   * Extension requests in a panel of their own, after the delay panel (user request 2026-12-17: read-only card
   * pages show the requests on one side, the status and delay on the other). Otherwise they close the delay panel.
   */
  separateExtensions?: boolean;
  /**
   * One card (user request 2026-12-17): the card's status opens this panel under `lead.title`, and the delay
   * follows as a section of the same card.
   */
  lead?: Readonly<{ title: string; content: ReactNode }>;
}>;

export const LEVEL_TONE: Record<DelayLevel, string> = { 1: "tone-warning", 2: "tone-warning", 3: "tone-danger" };

type Feedback = Readonly<{ tone: "success" | "danger"; text: string }> | null;

/**
 * Delay monitoring on a maintenance card (2026-12-13): the open delay with its
 * level, responsible person and reason; the extension requests with their
 * decisions; and the delay history. Progress itself is a status change on the
 * card (stage, inspection, task), never an action here.
 */
export function CardDelayPanel({ locale, messages, cardId, cardOpen, dueAt, data, viewerId, can, separateExtensions = false, lead }: Props) {
  const tx = useContentText();
  const copy = messages.delays;
  const format = formatters(locale);
  const refresh = useRefresh();
  const offline = useOffline();
  const record = useRecord();
  const asked = offline?.state.ops.some((op) => op.kind === "card.extension" && op.payload.cardId === cardId && isUnsent(op)) ?? false;
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<Feedback>(null);
  // Where the last result is shown: beside the delay, or in the extension requests (their own panel when separate).
  const [feedbackIn, setFeedbackIn] = useState<"delay" | "extensions">("delay");
  const [form, setForm] = useState<"reason" | "note" | "extension" | null>(null);
  const [text, setText] = useState("");
  const textId = useId();

  function run(action: () => Promise<DelayActionResult>, success: string, place: "delay" | "extensions" = "delay") {
    setFeedback(null);
    setFeedbackIn(place);
    startTransition(async () => {
      const result = await action().catch((): DelayActionResult => ({ ok: false, error: "failed" }));
      if (result.ok) {
        setForm(null);
        setText("");
        setFeedback({ tone: "success", text: success });
        refresh();
      } else {
        setFeedback({ tone: "danger", text: copy.errors[result.error] });
      }
    });
  }

  function askExtension(reason: ExtensionReason, note: string, due: string) {
    if (!record || !offline) return run(() => requestCardExtension(cardId, reason, note, due), copy.extension.submitted);
    setFeedback(null);
    setFeedbackIn("delay");
    startTransition(async () => {
      const sent = await record([{ kind: "card.extension", payload: { cardId, reason, text: note, due } }]).catch(() => null);
      if (!sent?.ok) return setFeedback({ tone: "danger", text: sent?.message ?? copy.errors[(sent && sent.error in copy.errors ? sent.error : "failed") as keyof typeof copy.errors] });
      setForm(null);
      setText("");
      setFeedback({ tone: "success", text: sent.saved ? offline.copy.saved.toast : copy.extension.submitted });
      refresh(true);
    });
  }

  if (data === null) {
    return (
      <Card kind="content" className={`card-delay-panel${lead ? " has-lead" : ""}`} aria-labelledby={`${textId}-title`}>
        {lead ? <header className="panel-head compact"><div className="panel-title"><h2 id={`${textId}-title`}>{lead.title}</h2></div></header> : null}
        {lead ? <div className="fleet-panel-body card-status-lead">{lead.content}</div> : null}
        {lead
          ? <div className="card-delay-subhead"><h3>{copy.panel.title}</h3></div>
          : <header className="panel-head compact"><div className="panel-title"><h2 id={`${textId}-title`}>{copy.panel.title}</h2></div></header>}
        <div className="card-delay-body"><p className="notice tone-danger" role="alert">{copy.dashboard.unavailable}</p></div>
      </Card>
    );
  }

  const open = data.open;
  const responsible = open !== null && open.responsibleId === viewerId;
  const pendingRequest = data.extensions.find((request) => request.status === "pending") ?? null;
  const latest = data.extensions[0] ?? null;
  const history = data.delays.filter((entry) => entry.delay.id !== open?.id);
  const openEvents = data.delays.find((entry) => entry.delay.id === open?.id)?.events ?? [];
  const pendingCount = data.extensions.filter((request) => request.status === "pending").length;
  const extensionList = (
    <ul className="admin-escalation-list card-delay-extensions">
      {data.extensions.map((request) => (
        <ExtensionRow
          key={request.id}
          locale={locale}
          messages={messages}
          request={request}
          pending={pending}
          showCard={false}
          canDecide={can.decide && request.status === "pending" && request.requestedById !== viewerId}
          canReverse={can.override && request.status !== "pending" && request.id === latest?.id && cardOpen}
          onDecide={(approve, note, override) => run(() => decideCardExtension(request.id, approve, note, override), copy.extension.decided, "extensions")}
        />
      ))}
    </ul>
  );

  const delayPanel = (
    // Laid out in sections (user request 2026-12-17): the due date, the open delay as one structured alert,
    // the actions, then extension requests and the history, each under its own heading.
    <Card kind="content" className={`card-delay-panel${lead ? " has-lead" : ""}`} aria-labelledby={`${textId}-title`}>
      {lead ? (
        <>
          <header className="panel-head compact"><div className="panel-title"><h2 id={`${textId}-title`}>{lead.title}</h2></div></header>
          <div className="fleet-panel-body card-status-lead">{lead.content}</div>
          <div className="card-delay-subhead">
            <h3>{copy.panel.title}</h3>
            <p>{copy.panel.description}</p>
          </div>
        </>
      ) : (
        <header className="panel-head compact">
          <div className="panel-title">
            <h2 id={`${textId}-title`}>{copy.panel.title}</h2>
            <p>{copy.panel.description}</p>
          </div>
        </header>
      )}

      <div className="card-delay-body">
        <p className="card-delay-due">
          <span>{dueAt ? fill(copy.panel.currentDue, { date: format.dateTime(dueAt) }) : copy.panel.noDue}</span>
          {data.originalDueAt && dueAt && Date.parse(data.originalDueAt) !== Date.parse(dueAt) ? <span>{fill(copy.panel.originalDue, { date: format.dateTime(data.originalDueAt) })}</span> : null}
        </p>

        {open ? (
          <div className={`card-delay-alert ${open.level === 3 ? "tone-danger" : "tone-warning"}`} role="status">
            <div className="card-delay-alert-head">
              <strong>{copy.types[open.type]}</strong>
              <span className={`status sm ${LEVEL_TONE[open.level]}`}>{fill(copy.levelLabel, { level: format.number(open.level), who: copy.levels[open.level] })}</span>
            </div>
            <ul className="card-delay-facts">
              <li>{fill(copy.panel.since, { time: format.dateTime(open.clockFrom) })}</li>
              <li>{open.responsible ? fill(copy.panel.responsible, { name: open.responsible }) : copy.panel.noResponsible}</li>
              <li>{copy.panel.reason}: <span className={open.reason ? undefined : "cell-muted"}>{tx(open.reason) ?? copy.panel.noReason}</span></li>
            </ul>
            {open.paused ? <p className="card-delay-note">{copy.panel.pausedNote}</p> : null}
            {open.type === "on_hold" ? <p className="card-delay-note">{copy.panel.holdNote}</p> : null}
          </div>
        ) : (
          <p className="request-update-status tone-success" role="status">{copy.panel.onTrack}</p>
        )}

        {feedback && !(separateExtensions && feedbackIn === "extensions") ? <p className={`request-update-status tone-${feedback.tone}`} role={feedback.tone === "danger" ? "alert" : "status"}>{feedback.text}</p> : null}

        {form === null ? (
          <div className="request-update-actions">
            {open && responsible ? <button type="button" className="btn primary" disabled={pending} onClick={() => { setForm("reason"); setText(open.reason ?? ""); }}>{copy.panel.recordReason}</button> : null}
            {open && can.acknowledge && !responsible && open.status === "detected" ? (
              <button type="button" className="btn" disabled={pending} onClick={() => run(() => actOnDelayAction(open.id, "acknowledge", null), copy.panel.saved)}>{copy.panel.acknowledge}</button>
            ) : null}
            {open && (can.note || responsible) ? <button type="button" className="btn" disabled={pending} onClick={() => { setForm("note"); setText(""); }}>{copy.panel.addNote}</button> : null}
            {cardOpen && can.requestExtension && dueAt && !pendingRequest && !asked ? (
              <button type="button" className="btn" disabled={pending} onClick={() => { setForm("extension"); setText(""); }}>{copy.extension.request}</button>
            ) : null}
          </div>
        ) : null}
        {cardOpen && can.requestExtension && !dueAt ? <p className="card-delay-hint">{copy.extension.needsDue}</p> : null}

        {open && (form === "reason" || form === "note") ? (
          <form
            className="request-update-form"
            aria-label={form === "reason" ? copy.panel.recordReason : copy.panel.addNote}
            onSubmit={(event) => { event.preventDefault(); run(() => actOnDelayAction(open.id, form, text), copy.panel.saved); }}
          >
            <label htmlFor={textId}>{form === "reason" ? copy.panel.reason : copy.panel.addNote}</label>
            <textarea id={textId} className="input" rows={3} maxLength={500} required value={text} placeholder={form === "reason" ? copy.panel.reasonPlaceholder : copy.panel.notePlaceholder} onChange={(event) => setText(event.target.value)} disabled={pending} />
            <div className="request-update-actions">
              <button type="submit" className="btn primary" disabled={pending || !text.trim()}>{copy.panel.save}</button>
              <button type="button" className="btn" disabled={pending} onClick={() => setForm(null)}>{copy.panel.cancel}</button>
            </div>
          </form>
        ) : null}

        {form === "extension" && dueAt ? (
          <ExtensionForm
            messages={messages}
            dueAt={dueAt}
            pending={pending}
            onCancel={() => setForm(null)}
            onSubmit={askExtension}
          />
        ) : null}
      </div>

      {!separateExtensions && data.extensions.length > 0 ? (
        <div className="card-delay-section">
          <h3>{copy.extension.listTitle}</h3>
          {extensionList}
        </div>
      ) : null}

      {open && openEvents.length > 0 ? <DelayHistory locale={locale} messages={messages} title={copy.panel.history} entries={[{ delay: open, events: openEvents }]} /> : null}
      {history.length > 0 ? <DelayHistory locale={locale} messages={messages} title={copy.panel.earlier} entries={history} /> : null}
    </Card>
  );
  if (!separateExtensions) return delayPanel;
  return (
    <>
      {delayPanel}
      <Card className="card-extensions-panel" compact titleId={`${textId}-extensions`} title={<>{copy.extension.listTitle}{pendingCount > 0 ? <b className="activity-tab-count">{format.number(pendingCount)}</b> : null}</>} description={copy.extension.listDescription} aria-labelledby={`${textId}-extensions`}>{feedback && feedbackIn === "extensions" ? <p className={`request-update-status card-extensions-feedback tone-${feedback.tone}`} role={feedback.tone === "danger" ? "alert" : "status"}>{feedback.text}</p> : null}{data.extensions.length > 0 ? extensionList : <div className="empty-state centered" role="status"><strong>{copy.extension.listEmpty}</strong></div>}</Card>
    </>
  );
}

function ExtensionForm({ messages, dueAt, pending, onCancel, onSubmit }: Readonly<{
  messages: Messages; dueAt: string; pending: boolean; onCancel: () => void; onSubmit: (reason: ExtensionReason, note: string, due: string) => void;
}>) {
  const copy = messages.delays.extension;
  const id = useId();
  const [reason, setReason] = useState<ExtensionReason>("parts");
  const [note, setNote] = useState("");
  const [due, setDue] = useState(toLocalInput(new Date(Date.parse(dueAt) + 86_400_000).toISOString()));
  return (
    <form className="request-update-form" aria-label={copy.title} onSubmit={(event) => { event.preventDefault(); onSubmit(reason, note, due); }}>
      <strong>{copy.title}</strong>
      <p className="fleet-panel-meta">{copy.description}</p>
      <label htmlFor={`${id}-reason`}>{copy.reasonLabel}</label>
      <select id={`${id}-reason`} className="select" value={reason} onChange={(event) => setReason(event.currentTarget.value as ExtensionReason)} disabled={pending}>
        {EXTENSION_REASONS.map((value) => <option key={value} value={value}>{copy.reasons[value]}</option>)}
      </select>
      <label htmlFor={`${id}-due`}>{copy.dueLabel}</label>
      <input id={`${id}-due`} className="input" type="datetime-local" required min={toLocalInput(dueAt)} value={due} onChange={(event) => setDue(event.currentTarget.value)} disabled={pending} />
      <label htmlFor={`${id}-note`}>{copy.noteLabel}</label>
      <textarea id={`${id}-note`} className="input" rows={3} maxLength={500} required={reason === "other"} value={note} placeholder={copy.notePlaceholder} onChange={(event) => setNote(event.target.value)} disabled={pending} />
      <div className="request-update-actions">
        <button type="submit" className="btn primary" disabled={pending || !due || (reason === "other" && !note.trim())}>{copy.submit}</button>
        <button type="button" className="btn" disabled={pending} onClick={onCancel}>{messages.delays.panel.cancel}</button>
      </div>
    </form>
  );
}

const STATUS_TONE = { pending: "tone-warning", approved: "tone-success", rejected: "tone-danger" } as const;

/** One extension request, with approve / reject (pending) or reverse (the latest decision, Admin). */
export function ExtensionRow({ locale, messages, request, pending, canDecide, canReverse, onDecide, href, showCard = true }: Readonly<{
  locale: Locale; messages: Messages; request: ExtensionRequest; pending: boolean; canDecide: boolean; canReverse: boolean;
  onDecide: (approve: boolean, note: string, override: boolean) => void;
  /** The card's code, vehicle, and branch line; left out on the card's own page. */
  showCard?: boolean;
  /** Dashboards: the card's code and vehicle, linked when given. */
  href?: string | null;
}>) {
  const tx = useContentText();
  const copy = messages.delays.extension;
  const format = formatters(locale);
  const [note, setNote] = useState("");
  const noteId = useId();
  const head = showCard && (request.cardNumber !== null || request.plate) ? [request.cardNumber !== null ? `MC-${request.cardNumber}` : null, request.plate, tx(request.branchName)].filter(Boolean).join(" · ") : null;
  const body = (
    <>
      {head ? <strong><bdi>{head}</bdi></strong> : null}
      <strong>{fill(copy.summary, { name: request.requestedBy, from: format.dateTime(request.currentDueAt), to: format.dateTime(request.requestedDueAt) })}</strong>
      <small>{copy.reasons[request.reason]}{request.note ? ` — ${tx(request.note)}` : ""} · {format.dateTime(request.createdAt)}</small>
      {request.decidedBy && request.decidedAt ? (
        <small>{fill(copy.decidedBy, { name: request.decidedBy, time: format.dateTime(request.decidedAt) })}{request.decisionNote ? ` — ${tx(request.decisionNote)}` : ""}{request.overridden ? ` · ${copy.overridden}` : ""}</small>
      ) : null}
    </>
  );
  return (
    <li>
      <div>
        {href ? <Link href={href}>{body}</Link> : body}
        {canDecide || canReverse ? (
          <div className="request-update-form">
            <label htmlFor={noteId}>{copy.decisionNote}</label>
            <textarea id={noteId} className="input" rows={2} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} disabled={pending} />
            <div className="request-update-actions">
              {canDecide ? (
                <>
                  <button type="button" className="btn primary" disabled={pending} onClick={() => onDecide(true, note, false)}>{copy.approve}</button>
                  <button type="button" className="btn" disabled={pending} onClick={() => onDecide(false, note, false)}>{copy.reject}</button>
                </>
              ) : null}
              {canReverse ? <button type="button" className="btn" disabled={pending} onClick={() => onDecide(request.status === "rejected", note, true)}>{copy.reverse}</button> : null}
            </div>
          </div>
        ) : null}
      </div>
      <span className={`status sm ${STATUS_TONE[request.status]}`}>{copy.statuses[request.status]}</span>
    </li>
  );
}

function DelayHistory({ locale, messages, title, entries }: Readonly<{
  locale: Locale; messages: Messages; title: string; entries: readonly Readonly<{ delay: Delay; events: readonly DelayEvent[] }>[];
}>) {
  const tx = useContentText();
  const copy = messages.delays;
  const format = formatters(locale);
  return (
    <details className="card-delay-history">
      <summary>{title}</summary>
      <ul className="admin-escalation-list">
        {entries.map(({ delay, events }) => (
          <li key={delay.id}>
            <div>
              <strong>{copy.types[delay.type]} · {format.dateTime(delay.detectedAt)}</strong>
              {delay.resolvedAt && delay.resolution ? <small>{copy.resolutions[delay.resolution]} · {format.dateTime(delay.resolvedAt)}</small> : null}
              {events.map((event) => (
                <small key={event.id}>
                  {format.dateTime(event.createdAt)} — {event.kind === "escalated" ? fill(copy.events.escalated, { level: format.number(event.level ?? delay.level) }) : copy.events[event.kind]}
                  {event.actor ? ` · ${event.actor}` : ""}
                  {/* A system note is a code (e.g. "extension_requested" on the automatic pause): shown in words. */}
                  {event.note ? `: ${(messages.fleet.detail.events as Readonly<Record<string, string>>)[event.note] ?? tx(event.note)}` : ""}
                </small>
              ))}
            </div>
            <span className={`status sm ${delay.status === "resolved" ? "tone-success" : LEVEL_TONE[delay.level]}`}>{copy.statuses[delay.status]}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
