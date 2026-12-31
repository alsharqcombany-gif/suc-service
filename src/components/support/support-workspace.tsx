"use client";

import { isLater, nowOrLater } from "@/features/offline/client/later";
import { useLiveUpdates } from "@/components/layout/live-updates";
import { compressImage } from "@/components/media/compress-image";
import { PhotoPreview } from "@/components/media/photo-preview";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type ChangeEvent, type FormEvent, type ReactNode } from "react";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { changeSupportTicket, fetchSupportTicket, fetchSupportTickets, markSupportTicketsSeen } from "@/features/support/actions";
import { PHOTO_MAX_BYTES } from "@/features/photos/model";
import {
  availableStatuses,
  canCreateTicket,
  canReply,
  DESCRIPTION_MAX,
  isOwner,
  MAX_ATTACHMENTS,
  matchesTicketFilter,
  matchesTicketSearch,
  REPLY_MAX,
  SUBJECT_MAX,
  SUPPORT_SEEN_EVENT,
  SUPPORT_STATUSES,
  type SupportAttachment,
  type SupportError,
  type SupportStatus,
  type SupportTicketDetail,
  type SupportTicketSummary,
  type TicketFilter,
} from "@/features/support/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import type { SystemRoleKey } from "@/lib/roles";
import { useViewOnly } from "@/components/layout/view-only";
import { Card } from "@/components/layout/card";
import { SAUDI_TIME_ZONE } from "@/components/fleet/format";
import { TranslatedMessage, useContentText } from "@/components/i18n/content-text";
import { OnDeviceRows } from "@/components/offline/on-device";
import { useOffline } from "@/components/offline/offline-provider";
import { FormDraft } from "@/components/offline/form-draft";
import { useFormError, useRecord } from "@/components/offline/use-local";
import { keepTicket, ticketHere } from "@/features/offline/client/threads";
import { isUnsent, type OfflineOp } from "@/features/offline/model";

export type SupportState =
  | { kind: "error"; reason: "forbidden" | "notConfigured" | "unavailable" }
  | { kind: "ready"; tickets: SupportTicketSummary[] };

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  title: string;
  currentUserId: string;
  /** Mirrors the server's `support:manage` for display only; every action is re-checked on the server. */
  canManage: boolean;
  state: SupportState;
  initialTicketId?: string;
}>;

type Detail = { status: "loading" } | { status: "error"; error: SupportError } | { status: "ready"; data: SupportTicketDetail };
type Pane = { kind: "none" } | { kind: "new" } | { kind: "ticket"; id: string };

const LIST_REFRESH_MS = 30_000;
const DETAIL_REFRESH_MS = 15_000;
/** Both, while the live connection is up. */
const LIVE_REFRESH_MS = 180_000;
const ACCEPT = "image/jpeg,image/png,image/webp";
const STATUS_TONE: Record<SupportStatus, string> = { open: "tone-info", in_progress: "tone-warning", resolved: "tone-success", closed: "tone-neutral" };

type Draft = { file: File; url: string };

/** Selected images with previews; validates count, size and type before upload (the server re-validates bytes). */
function useImageDrafts(onError: (error: SupportError | null) => void) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const draftsRef = useRef(drafts);
  useEffect(() => { draftsRef.current = drafts; }, [drafts]);
  useEffect(() => () => draftsRef.current.forEach((draft) => URL.revokeObjectURL(draft.url)), []);

  const add = async (event: ChangeEvent<HTMLInputElement>) => {
    const picked = Array.from(event.currentTarget.files ?? []);
    event.currentTarget.value = "";
    if (picked.length === 0) return;
    if (drafts.length + picked.length > MAX_ATTACHMENTS) return onError("tooManyFiles");
    if (picked.some((file) => !ACCEPT.split(",").includes(file.type))) return onError("invalidFile");
    // Global image rule: images are compressed on the device before upload.
    let files: File[];
    try {
      files = await Promise.all(picked.map((file) => compressImage(file)));
    } catch {
      return onError("invalidFile");
    }
    if (files.some((file) => file.size > PHOTO_MAX_BYTES)) return onError("tooLarge");
    onError(null);
    setDrafts((current) => [...current, ...files.map((file) => ({ file, url: URL.createObjectURL(file) }))].slice(0, MAX_ATTACHMENTS));
  };
  const remove = (index: number) => setDrafts((current) => {
    URL.revokeObjectURL(current[index].url);
    return current.filter((_, position) => position !== index);
  });
  const clear = () => setDrafts((current) => {
    current.forEach((draft) => URL.revokeObjectURL(draft.url));
    return [];
  });
  /** Those of an unfinished form. */
  const restore = (files: readonly File[]) => { clear(); setDrafts(files.map((file) => ({ file, url: URL.createObjectURL(file) }))); };
  return { drafts, add, remove, clear, restore };
}

async function postForm(url: string, form: FormData): Promise<{ ok: true; detail: SupportTicketDetail } | { ok: false; error: SupportError }> {
  try {
    const response = await fetch(url, { method: "POST", body: form, credentials: "same-origin" });
    const payload = (await response.json().catch(() => null)) as { detail?: SupportTicketDetail; error?: SupportError } | null;
    if (response.ok && payload?.detail) return { ok: true, detail: payload.detail };
    if (response.status === 401) return { ok: false, error: "forbidden" };
    return { ok: false, error: payload?.error ?? "failed" };
  } catch {
    return { ok: false, error: "failed" };
  }
}

const FAILED = { ok: false as const, error: "failed" as const };
type SupportAnswer = { ok: true; detail: SupportTicketDetail | null } | { ok: false; error: SupportError };
/** Sends a request or a reply; `detail` null: it is on this device only, for now. */
function usePostSupport(errors: Readonly<Record<string, string>>) {
  const record = useRecord();
  return async (url: string, form: FormData, op: Readonly<{ kind: "support.create" | "support.reply"; ticketId?: string }>): Promise<SupportAnswer> => {
    if (!record) return postForm(url, form);
    const files = form.getAll("attachments").filter((value): value is File => value instanceof File);
    const payload = Object.fromEntries([...form.entries()].filter(([name]) => name !== "attachments"));
    const sent = await record([{ kind: op.kind, entityId: op.ticketId ?? null, payload, files: files.map((file) => ({ field: "attachments", blob: file, name: file.name })), label: String(payload.subject ?? payload.body ?? "").slice(0, 60) }], { draft: op.ticketId ? `support.reply:${op.ticketId}` : "support.create" });
    if (!sent.ok) return { ok: false, error: (sent.error in errors ? sent.error : "failed") as SupportError };
    const id = op.ticketId ?? sent.result.id;
    if (sent.saved || typeof id !== "string") return { ok: true, detail: null };
    const read = await fetchSupportTicket(id).catch(() => null);
    return { ok: true, detail: read?.ok ? read.detail : null };
  };
}
const waitingRows = (ops: readonly OfflineOp[], time: (at: string) => string) => ops.map((op) => ({ id: op.id, title: String(op.payload.subject ?? op.payload.body ?? ""), note: op.payload.subject ? String(op.payload.description ?? "") : null, time: time(new Date(op.capturedAt).toISOString()) }));

function summaryOf(detail: SupportTicketDetail): SupportTicketSummary {
  const { ticket } = detail;
  return {
    id: ticket.id, number: ticket.number, subject: ticket.subject, status: ticket.status,
    createdBy: ticket.createdBy, createdByName: ticket.createdByName, createdByRole: ticket.createdByRole,
    assignedTo: ticket.assignedTo, assignedToName: ticket.assignedToName,
    createdAt: ticket.createdAt, activityAt: ticket.activityAt, unread: false,
  };
}

export function SupportWorkspace({ locale, messages, title, currentUserId, canManage, state, initialTicketId }: Props) {
  const tx = useContentText();
  const copy = messages.supportPage;
  const ready = state.kind === "ready";
  const [tickets, setTickets] = useState<SupportTicketSummary[]>(ready ? state.tickets : []);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<TicketFilter>(canManage ? "active" : "all");
  // The support desk handles tickets and never files one, so it starts on "select a ticket".
  // Viewing another account: no new tickets or replies (the server refuses writes there anyway).
  const viewOnly = useViewOnly();
  const canCreate = ready && !viewOnly && canCreateTicket({ id: currentUserId, manage: canManage });
  const [pane, setPane] = useState<Pane>(canCreate ? { kind: "new" } : { kind: "none" });
  const [detail, setDetail] = useState<Detail | null>(null);
  const requestRef = useRef(0);
  const detailRef = useRef<HTMLElement>(null);
  const dateFormat = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: SAUDI_TIME_ZONE }), [locale]);
  const numberFormat = useMemo(() => new Intl.NumberFormat(locale), [locale]);

  const roleLabel = (role: string | null) => (role && role in messages.navigation.roles ? messages.navigation.roles[role as SystemRoleKey] : null);
  const ticketNumber = (number: number) => copy.ticketNumber.replace("{number}", numberFormat.format(number));
  const errorText = (error: SupportError) => copy.errors[error];

  // One support person: no "assigned to me" / "unassigned" filters.
  const filters: TicketFilter[] = canManage ? ["active", "finished", "all"] : ["all", "active", "finished"];
  const visible = useMemo(
    () => tickets.filter((ticket) => matchesTicketFilter(ticket, filter) && matchesTicketSearch(ticket, query, tx)),
    [tickets, filter, query, tx],
  );
  const unreadCount = tickets.filter((ticket) => ticket.unread).length;
  const ticketCounts = {
    total: tickets.length,
    open: tickets.filter((ticket) => ticket.status === "open").length,
    inProgress: tickets.filter((ticket) => ticket.status === "in_progress").length,
    resolved: tickets.filter((ticket) => ticket.status === "resolved").length,
  };
  const selectedId = pane.kind === "ticket" ? pane.id : null;
  const offline = useOffline();
  const reader = offline?.userId ?? null;
  const online = offline?.state.online ?? true;
  const selectedIdRef = useRef(selectedId);
  useEffect(() => { selectedIdRef.current = selectedId; }, [selectedId]);

  // Opening this page marks the tickets it shows read (existing per-ticket marks) and clears the Support
  // badge at once (v3 brief §6). They keep their "unread" look for this visit. Refused while viewing another account.
  const seenOnOpen = useRef(false);
  useEffect(() => {
    if (seenOnOpen.current || !ready) return;
    seenOnOpen.current = true;
    const ids = tickets.filter((ticket) => ticket.unread).map((ticket) => ticket.id).slice(0, 200);
    if (ids.length === 0) return;
    void markSupportTicketsSeen(ids).then((result) => {
      if (result.ok) window.dispatchEvent(new Event(SUPPORT_SEEN_EVENT));
    }, () => undefined);
  }, [ready, tickets]);

  const mergeSummary = useCallback((summary: SupportTicketSummary) => {
    setTickets((current) => [summary, ...current.filter((ticket) => ticket.id !== summary.id)]
      .sort((a, b) => Date.parse(b.activityAt) - Date.parse(a.activityAt)));
  }, []);

  const showDetail = useCallback((data: SupportTicketDetail) => {
    setDetail({ status: "ready", data });
    mergeSummary(summaryOf(data));
  }, [mergeSummary]);

  const syncUrl = (ticketId: string | null) => {
    const url = new URL(window.location.href);
    if (ticketId) url.searchParams.set("ticket", ticketId);
    else url.searchParams.delete("ticket");
    window.history.replaceState(window.history.state, "", url);
  };

  const openTicket = useCallback((ticketId: string, options?: { quiet?: boolean }) => {
    const request = ++requestRef.current;
    if (!options?.quiet) {
      setPane({ kind: "ticket", id: ticketId });
      setDetail({ status: "loading" });
      syncUrl(ticketId);
      // Single-column layouts: bring the ticket into view.
      window.requestAnimationFrame(() => {
        if (window.matchMedia("(max-width: 760px)").matches) detailRef.current?.scrollIntoView({ block: "start", behavior: "smooth" });
      });
    }
    /** Without a connection: the ticket as this device last read it. */
    const failed = async (error: SupportError) => {
      if (options?.quiet) return;
      const kept = reader && error === "failed" ? await ticketHere(reader, ticketId).catch(() => null) : null;
      if (request === requestRef.current) setDetail(kept ? { status: "ready", data: kept } : { status: "error", error });
    };
    if (!online) return void failed("failed");
    void fetchSupportTicket(ticketId).then(
      (result) => {
        if (request !== requestRef.current) return;
        if (!result.ok) return void failed(result.error);
        showDetail(result.detail);
        if (reader) void keepTicket(reader, result.detail).catch(() => {});
      },
      () => void failed("failed"),
    );
  }, [showDetail, reader, online]);

  // A ticket that could not be shown without a connection is opened when it returns.
  const wasOnline = useRef(online);
  useEffect(() => {
    const returned = online && !wasOnline.current;
    wasOnline.current = online;
    if (returned && selectedId && detail?.status === "error") openTicket(selectedId);
  }, [online, selectedId, detail, openTicket]);

  function startNewTicket() {
    requestRef.current++;
    setPane({ kind: "new" });
    setDetail(null);
    syncUrl(null);
  }

  // Open the ticket from the URL (notification links) once.
  const openedInitial = useRef(false);
  useEffect(() => {
    if (openedInitial.current || !ready || !initialTicketId) return;
    openedInitial.current = true;
    openTicket(initialTicketId);
  }, [initialTicketId, openTicket, ready]);

  // The list and the open ticket are read again when a ticket changed; the timers cover a lost live connection.
  useLiveUpdates(["support"], async () => {
    const result = await fetchSupportTickets();
    if (result.ok) setTickets(result.data.tickets.map((ticket) => (ticket.id === selectedIdRef.current ? { ...ticket, unread: false } : ticket)));
  }, { enabled: ready, minGapMs: 1_000, baseMs: LIST_REFRESH_MS, liveMs: LIVE_REFRESH_MS });

  const detailReady = detail?.status === "ready";
  useLiveUpdates(["support"], () => { if (selectedId) openTicket(selectedId, { quiet: true }); }, {
    enabled: selectedId !== null && detailReady,
    match: (signal) => !signal.refs || (selectedId !== null && signal.refs.includes(selectedId)),
    baseMs: DETAIL_REFRESH_MS,
    liveMs: LIVE_REFRESH_MS,
  });

  return (
    <>
      <DashboardHeader
        title={title}
        description={canManage ? copy.descriptionManage : copy.description}
        messages={messages}
        showControls={false}
        showHeaderImage={false}
        action={canCreate ? (
          <button className="btn primary" type="button" onClick={startNewTicket}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
            {copy.newTicket}
          </button>
        ) : state.kind === "error" && state.reason === "notConfigured" ? <span className="status tone-neutral">{copy.sourcePending}</span> : undefined}
      />
      {ready ? (
        <section className="support-summary" aria-label={copy.listTitle}>
          {([
            [copy.listTitle, ticketCounts.total, "tone-brand"],
            [copy.statuses.open, ticketCounts.open, "tone-info"],
            [copy.statuses.in_progress, ticketCounts.inProgress, "tone-warning"],
            [copy.statuses.resolved, ticketCounts.resolved, "tone-success"],
          ] as const).map(([label, count, tone]) => (
            <Card as="article" className="support-stat" key={label}><span className={`status sm ${tone}`}>{label}</span><strong>{numberFormat.format(count)}</strong></Card>
          ))}
        </section>
      ) : null}
      <section className="communications-layout support-layout" aria-label={title}>
        <Card as="aside" kind="content" className="communications-list-panel" titleId="support-list-title" title={copy.listTitle} description={canManage ? copy.listDescriptionAll : copy.listDescriptionOwn} actions={unreadCount > 0 ? (
              <span className="status tone-brand communications-count" aria-label={copy.unreadCount.replace("{count}", numberFormat.format(unreadCount))}>{numberFormat.format(unreadCount)}</span>
            ) : null} aria-labelledby="support-list-title"><div className="communications-search-wrap support-list-tools">
            <label className="search-control communications-search">
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></svg>
              <span className="sr-only">{copy.searchLabel}</span>
              <input type="search" placeholder={copy.searchPlaceholder} value={query} onChange={(event) => setQuery(event.target.value)} disabled={!ready} />
            </label>
            <div className="chip-group" role="group" aria-label={copy.filtersLabel}>
              {filters.map((key) => {
                const count = tickets.filter((ticket) => matchesTicketFilter(ticket, key)).length;
                return (
                  <button key={key} type="button" className="chip" aria-pressed={filter === key} onClick={() => setFilter(key)} disabled={!ready}>
                    {copy.filters[key]}<b>{numberFormat.format(count)}</b>
                  </button>
                );
              })}
            </div>
          </div>{state.kind === "error" ? (
            <ListMessage
              role="alert"
              title={state.reason === "forbidden" ? copy.errors.forbidden : copy.loadErrorTitle}
              description={state.reason === "notConfigured" ? copy.notConfiguredDescription : state.reason === "unavailable" ? copy.loadErrorDescription : undefined}
              action={state.reason === "unavailable" ? <button className="btn secondary" type="button" onClick={() => window.location.reload()}>{copy.retry}</button> : undefined}
            />
          ) : tickets.length === 0 ? (
            <ListMessage title={copy.emptyTitle} description={canManage ? copy.emptyDescriptionAll : copy.emptyDescription} />
          ) : visible.length === 0 ? (
            <ListMessage role="status" title={copy.noResults} />
          ) : (
            <ul className="communications-contacts support-tickets">
              {visible.map((ticket) => (
                <li key={ticket.id}>
                  <button type="button" className={`communications-contact support-ticket${ticket.unread ? " is-unread" : ""}`} aria-current={ticket.id === selectedId ? "true" : undefined} onClick={() => openTicket(ticket.id)}>
                    <span className="communications-contact-body">
                      <span className="communications-contact-line">
                        <strong>{tx(ticket.subject)}</strong>
                        <time dateTime={ticket.activityAt} suppressHydrationWarning>{dateFormat.format(new Date(ticket.activityAt))}</time>
                      </span>
                      <span className="support-ticket-meta">
                        <span>{ticketNumber(ticket.number)}</span>
                        {canManage ? <span>{ticket.createdByName}{roleLabel(ticket.createdByRole) ? ` · ${roleLabel(ticket.createdByRole)}` : ""}</span> : null}
                      </span>
                      <span className="support-ticket-badges">
                        <span className={`status sm ${STATUS_TONE[ticket.status]}`}>{copy.statuses[ticket.status]}</span>
                        {ticket.unread ? <span className="status sm tone-brand">{copy.unreadLabel}</span> : null}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}</Card>

        <Card kind="content" className="communications-thread-panel support-detail-panel" ref={detailRef} aria-labelledby="support-detail-title">{pane.kind === "new" && canCreate ? (
            <NewTicketForm
              messages={messages}
              onCancel={() => setPane({ kind: "none" })}
              onCreated={(created) => {
                requestRef.current++;
                if (!created) return void (setPane({ kind: "none" }), syncUrl(null));
                setPane({ kind: "ticket", id: created.ticket.id });
                syncUrl(created.ticket.id);
                showDetail(created);
                setFilter((current) => (matchesTicketFilter(created.ticket, current) ? current : "all"));
              }}
            />
          ) : pane.kind === "ticket" && detail?.status === "ready" ? (
            <TicketDetail
              key={detail.data.ticket.id}
              locale={locale}
              messages={messages}
              data={detail.data}
              currentUserId={currentUserId}
              canManage={canManage}
              dateFormat={dateFormat}
              ticketNumber={ticketNumber}
              roleLabel={roleLabel}
              errorText={errorText}
              onUpdated={showDetail}
            />
          ) : (
            <>
              <header className="panel-head communications-thread-head">
                <div className="panel-title">
                  <h2 id="support-detail-title">{copy.detailTitle}</h2>
                  <p>{copy.detailDescription}</p>
                </div>
              </header>
              <div className="communications-thread-empty" role={detail?.status === "error" && online ? "alert" : "status"} aria-busy={detail?.status === "loading" || undefined}>
                <span className="communications-empty-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24"><path d="M4 13v-2a8 8 0 0 1 16 0v2" /><rect x="3" y="12" width="4" height="7" rx="2" /><rect x="17" y="12" width="4" height="7" rx="2" /><path d="M17 19a5 3 0 0 1-5 3h-2" /></svg>
                </span>
                {detail?.status === "loading" ? (
                  <strong>{copy.detailLoading}</strong>
                ) : detail?.status === "error" && selectedId && offline && !online ? (
                  <><strong>{offline.copy.live.unreadTitle}</strong><p>{offline.copy.live.unreadTicket}</p></>
                ) : detail?.status === "error" && selectedId ? (
                  <>
                    <strong>{detail.error === "notFound" ? copy.errors.notFound : copy.detailLoadError}</strong>
                    {detail.error !== "notFound" ? <button className="btn secondary" type="button" onClick={() => openTicket(selectedId)}>{copy.retry}</button> : null}
                  </>
                ) : (
                  <>
                    <strong>{copy.noTicketTitle}</strong>
                    <p>{canManage ? copy.noTicketDescriptionManage : copy.noTicketDescription}</p>
                    {canCreate ? <button className="btn secondary" type="button" onClick={startNewTicket}>{copy.newTicket}</button> : null}
                  </>
                )}
              </div>
            </>
          )}</Card>
      </section>
    </>
  );
}

function ListMessage({ title, description, action, role }: Readonly<{ title: string; description?: string; action?: ReactNode; role?: "status" | "alert" }>) {
  return (
    <div className="empty-state centered communications-list-empty" role={role}>
      <strong>{title}</strong>
      {description ? <p>{description}</p> : null}
      {action}
    </div>
  );
}

/** Image picker with previews, shared by the new-ticket form and the reply composer. */
function ImagePicker({ messages, drafts, onAdd, onRemove, disabled, inputId }: Readonly<{
  messages: Messages;
  drafts: Draft[];
  onAdd: (event: ChangeEvent<HTMLInputElement>) => void | Promise<void>;
  onRemove: (index: number) => void;
  disabled?: boolean;
  inputId: string;
}>) {
  const copy = messages.supportPage;
  return (
    <div className="support-image-picker">
      <label className={`btn secondary sm support-attach${disabled || drafts.length >= MAX_ATTACHMENTS ? " is-disabled" : ""}`} htmlFor={inputId}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2" /><circle cx="9" cy="10" r="1.8" /><path d="m21 16-5-5-8 8" /></svg>
        {copy.attachLabel}
      </label>
      <input id={inputId} className="sr-only" type="file" accept={ACCEPT} multiple onChange={(event) => void onAdd(event)} disabled={disabled || drafts.length >= MAX_ATTACHMENTS} />
      {drafts.length > 0 ? (
        <ul className="support-drafts" aria-label={copy.attachmentsLabel}>
          {drafts.map((draft, index) => (
            <li key={draft.url}>
              <PhotoPreview messages={messages} photos={drafts.map((each) => ({ src: each.url, alt: each.file.name }))} index={index} />
              <button type="button" className="icon-btn sm" onClick={() => onRemove(index)} aria-label={copy.removeAttachment.replace("{name}", draft.file.name)} disabled={disabled}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function NewTicketForm({ messages, onCancel, onCreated }: Readonly<{ messages: Messages; onCancel: () => void; onCreated: (detail: SupportTicketDetail | null) => void }>) {
  const copy = messages.supportPage;
  const post = usePostSupport(copy.errors);
  const formError = useFormError();
  const [subject, setSubject] = useState("");
  const [description, setDescription] = useState("");
  const [error, setError] = useState<SupportError | null>(null);
  const [pending, startTransition] = useTransition();
  const images = useImageDrafts(setError);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    if (subject.trim().length < 2 || description.trim().length < 2) {
      setError("invalid");
      return;
    }
    const form = new FormData();
    form.set("subject", subject);
    form.set("description", description);
    images.drafts.forEach((draft) => form.append("attachments", draft.file));
    startTransition(async () => {
      const result = await post("/api/support/tickets", form, { kind: "support.create" }).catch(() => FAILED);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      images.clear();
      onCreated(result.detail);
    });
  }

  return (
    <>
      <header className="panel-head communications-thread-head">
        <div className="panel-title">
          <h2 id="support-detail-title">{copy.newTitle}</h2>
          <p>{copy.newDescription}</p>
        </div>
      </header>
      <form className="form-stack support-new-form" onSubmit={submit} aria-labelledby="support-detail-title" aria-busy={pending || undefined} noValidate>
        <FormDraft name="support.create" state={{ subject, description, files: images.drafts.map((draft) => draft.file) }} restore={(draft) => { setSubject(draft.subject); setDescription(draft.description); images.restore(draft.files); }} />
        <label className="field">
          <span className="field-label">{copy.subjectLabel}</span>
          <input className="input" name="subject" value={subject} onChange={(event) => setSubject(event.target.value)} maxLength={SUBJECT_MAX} placeholder={copy.subjectPlaceholder} required aria-invalid={error === "invalid" && subject.trim().length < 2 ? true : undefined} />
        </label>
        <label className="field">
          <span className="field-label">{copy.descriptionLabel}</span>
          <textarea className="textarea" name="description" rows={7} value={description} onChange={(event) => setDescription(event.target.value)} maxLength={DESCRIPTION_MAX} placeholder={copy.descriptionPlaceholder} required aria-invalid={error === "invalid" && description.trim().length < 2 ? true : undefined} />
        </label>
        <div className="field">
          <span className="field-label">{copy.attachmentsLabel}</span>
          <ImagePicker messages={messages} drafts={images.drafts} onAdd={images.add} onRemove={images.remove} disabled={pending} inputId="support-new-images" />
          <span className="hint">{copy.attachHint.replace("{count}", String(MAX_ATTACHMENTS))}</span>
        </div>
        {error ? <p className="communications-send-error support-form-error" role="alert">{formError(copy.errors[error])}</p> : null}
        <div className="form-actions">
          <button className="btn primary" type="submit" disabled={pending} aria-busy={pending || undefined}>{pending ? copy.submitting : copy.submit}</button>
          <button className="btn secondary" type="button" onClick={onCancel} disabled={pending}>{copy.cancel}</button>
        </div>
      </form>
    </>
  );
}

function AttachmentGrid({ attachments, messages }: Readonly<{ attachments: SupportAttachment[]; messages: Messages }>) {
  const copy = messages.supportPage;
  if (attachments.length === 0) return null;
  return (
    <ul className="support-attachments" aria-label={copy.attachmentsLabel}>
      {attachments.map((attachment, index) => (
        <li key={attachment.id}>
          {attachment.url ? (
            <a href={attachment.url} target="_blank" rel="noopener noreferrer" aria-label={copy.openImage.replace("{index}", String(index + 1))}>
              {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed Storage URL */}
              <img src={attachment.url} alt="" loading="lazy" />
            </a>
          ) : <span className="support-attachment-missing">{copy.imageUnavailable}</span>}
        </li>
      ))}
    </ul>
  );
}

function TicketDetail({ locale, messages, data, currentUserId, canManage, dateFormat, ticketNumber, roleLabel, errorText, onUpdated }: Readonly<{
  locale: Locale;
  messages: Messages;
  data: SupportTicketDetail;
  currentUserId: string;
  canManage: boolean;
  dateFormat: Intl.DateTimeFormat;
  ticketNumber: (number: number) => string;
  roleLabel: (role: string | null) => string | null;
  errorText: (error: SupportError) => string;
  onUpdated: (detail: SupportTicketDetail) => void;
}>) {
  const tx = useContentText();
  const copy = messages.supportPage;
  const { ticket, timeline, attachments } = data;
  const actor = { id: currentUserId, manage: canManage };
  const access = { createdBy: ticket.createdBy, status: ticket.status };
  const owner = isOwner(actor, access);
  const viewOnly = useViewOnly();
  const post = usePostSupport(copy.errors);
  const formError = useFormError();
  const waiting = (useOffline()?.state.ops ?? []).filter((op) => op.kind === "support.reply" && op.entityId === ticket.id && isUnsent(op));
  const replyAllowed = !viewOnly && canReply(actor, access);
  const statuses = viewOnly ? [] : availableStatuses(actor, access);
  const [body, setBody] = useState("");
  const [error, setError] = useState<SupportError | null>(null);
  const [confirmClose, setConfirmClose] = useState(false);
  const [sending, startSending] = useTransition();
  const [updating, startUpdating] = useTransition();
  const images = useImageDrafts(setError);
  const endRef = useRef<HTMLDivElement>(null);
  const timelineLength = timeline.length;

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [timelineLength]);

  const byMessage = (messageId: string | null) => attachments.filter((attachment) => attachment.messageId === messageId);
  const nameOf = (authorId: string, name: string) => (authorId === currentUserId ? copy.you : name);

  function change(update: { status: SupportStatus }) {
    setConfirmClose(false);
    startUpdating(async () => {
      const result = await nowOrLater({ action: "support.change", args: [ticket.id, update], entityId: ticket.id }, () => changeSupportTicket(ticket.id, update)).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setError(null);
      if (isLater(result)) return;
      onUpdated(result.detail);
    });
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!replyAllowed || sending) return;
    if (!body.trim()) {
      setError("invalid");
      return;
    }
    const form = new FormData();
    form.set("body", body);
    images.drafts.forEach((draft) => form.append("attachments", draft.file));
    startSending(async () => {
      const result = await post(`/api/support/tickets/${encodeURIComponent(ticket.id)}/messages`, form, { kind: "support.reply", ticketId: ticket.id }).catch(() => FAILED);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setError(null);
      setBody("");
      images.clear();
      if (result.detail) onUpdated(result.detail);
    });
  }

  const busy = sending || updating;

  return (
    <>
      <header className="panel-head communications-thread-head support-detail-head">
        <div className="panel-title">
          <h2 id="support-detail-title">{tx(ticket.subject)}</h2>
          <p className="support-detail-meta">
            <span>{ticketNumber(ticket.number)}</span>
            <span>{copy.requester}: {nameOf(ticket.createdBy, ticket.createdByName)}{roleLabel(ticket.createdByRole) ? ` · ${roleLabel(ticket.createdByRole)}` : ""}</span>
            <span>{copy.createdAt}: <time dateTime={ticket.createdAt} suppressHydrationWarning>{dateFormat.format(new Date(ticket.createdAt))}</time></span>
          </p>
        </div>
        <span className={`status ${STATUS_TONE[ticket.status]}`}>{copy.statuses[ticket.status]}</span>
      </header>

      {canManage ? (
        <div className="support-manage" role="group" aria-label={copy.manageLabel}>
          <label className="field">
            <span className="field-label">{copy.statusLabel}</span>
            <select className="input" value={ticket.status} disabled={busy} onChange={(event) => change({ status: event.currentTarget.value as SupportStatus })}>
              {SUPPORT_STATUSES.map((status) => (
                <option key={status} value={status} disabled={status !== ticket.status && !statuses.includes(status)}>{copy.statuses[status]}</option>
              ))}
            </select>
          </label>
        </div>
      ) : owner && statuses.length > 0 ? (
        <div className="support-manage support-owner-actions" role="group" aria-label={copy.manageLabel}>
          {statuses.includes("open") ? (
            <button className="btn secondary sm" type="button" disabled={busy} onClick={() => change({ status: "open" })}>{copy.reopen}</button>
          ) : null}
          {statuses.includes("closed") ? (confirmClose ? (
            <>
              <span className="support-confirm-text">{copy.closeConfirm}</span>
              <button className="btn primary sm" type="button" disabled={busy} onClick={() => change({ status: "closed" })}>{copy.closeConfirmYes}</button>
              <button className="btn secondary sm" type="button" disabled={busy} onClick={() => setConfirmClose(false)}>{copy.cancel}</button>
            </>
          ) : (
            <button className="btn secondary sm" type="button" disabled={busy} onClick={() => setConfirmClose(true)}>{copy.closeTicket}</button>
          )) : null}
        </div>
      ) : null}

      <div className="communications-messages support-timeline" role="log" aria-live="polite" aria-labelledby="support-detail-title" lang={locale}>
        <article className={`communications-message support-message${owner ? " is-mine" : ""}`}>
          <span className="support-message-author">{nameOf(ticket.createdBy, ticket.createdByName)}</span>
          <p><TranslatedMessage text={ticket.description} label={messages.translation.messageLabel}>{ticket.description}</TranslatedMessage></p>
          <AttachmentGrid attachments={byMessage(null)} messages={messages} />
          <time dateTime={ticket.createdAt} suppressHydrationWarning>{dateFormat.format(new Date(ticket.createdAt))}</time>
        </article>
        {timeline.map((entry) => {
          if (entry.kind === "message") {
            return (
              <article key={entry.id} className={`communications-message support-message${entry.authorId === currentUserId ? " is-mine" : ""}${entry.authorIsSupport ? " is-support" : ""}`}>
                <span className="support-message-author">
                  {nameOf(entry.authorId, entry.authorName)}
                  {entry.authorIsSupport ? <span className="status sm no-dot tone-brand">{copy.supportTeam}</span> : null}
                </span>
                <p><TranslatedMessage text={entry.body} label={messages.translation.messageLabel}>{entry.body}</TranslatedMessage></p>
                <AttachmentGrid attachments={byMessage(entry.id)} messages={messages} />
                <time dateTime={entry.createdAt} suppressHydrationWarning>{dateFormat.format(new Date(entry.createdAt))}</time>
              </article>
            );
          }
          const name = nameOf(entry.authorId, entry.authorName);
          const text = entry.kind === "status"
            ? copy.eventStatus.replace("{name}", name).replace("{status}", entry.status ? copy.statuses[entry.status] : "—")
            : entry.assignedTo
              ? copy.eventAssigned.replace("{name}", name).replace("{assignee}", nameOf(entry.assignedTo, entry.assignedToName ?? "—"))
              : copy.eventUnassigned.replace("{name}", name);
          return (
            <p key={entry.id} className="support-event">
              <span>{text}</span>
              <time dateTime={entry.createdAt} suppressHydrationWarning>{dateFormat.format(new Date(entry.createdAt))}</time>
            </p>
          );
        })}
        <OnDeviceRows rows={waitingRows(waiting, (at) => dateFormat.format(new Date(at)))} />
        <div ref={endRef} />
      </div>

      {error ? <p className="communications-send-error" role="alert">{formError(errorText(error))}</p> : null}
      {replyAllowed ? (
        <form className="support-composer" onSubmit={send} aria-label={copy.replyLabel} aria-busy={sending || undefined}>
          <FormDraft name={`support.reply:${ticket.id}`} state={{ body, files: images.drafts.map((draft) => draft.file) }} restore={(draft) => { setBody(draft.body); images.restore(draft.files); }} />
          {!canManage && ticket.status === "resolved" ? <p className="notice support-composer-notice">{copy.resolvedNotice}</p> : null}
          <textarea
            className="textarea"
            rows={3}
            value={body}
            maxLength={REPLY_MAX}
            placeholder={copy.replyPlaceholder}
            aria-label={copy.replyLabel}
            disabled={busy}
            onChange={(event) => setBody(event.target.value)}
          />
          <div className="support-composer-actions">
            <ImagePicker messages={messages} drafts={images.drafts} onAdd={images.add} onRemove={images.remove} disabled={busy} inputId={`support-reply-images-${ticket.id}`} />
            <button className="btn primary" type="submit" disabled={busy || body.trim() === ""} aria-busy={sending || undefined}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 12 16-8-5 16-3-6-8-2Z" /><path d="m12 14 4-5" /></svg>
              {sending ? copy.sending : copy.sendReply}
            </button>
          </div>
        </form>
      ) : (
        <p className="notice support-closed-notice" role="status">{canManage ? copy.closedNoticeManage : copy.closedNotice}</p>
      )}
    </>
  );
}
