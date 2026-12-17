"use client";

import { useEffect, useMemo, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { loadCommunicationThread, sendCommunicationMessage } from "@/features/communications/actions";
import { onConversationActivity, pulseNow, setViewingConversation } from "@/components/layout/notification-pulse";
import { matchesContactSearch, MESSAGE_MAX_LENGTH, type CommunicationContact, type CommunicationError, type CommunicationMessage } from "@/features/communications/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

export type CommunicationsState =
  | { kind: "loading" }
  | { kind: "error"; reason: "forbidden" | "notConfigured" | "unavailable" | "viewOnly" }
  | { kind: "ready"; currentUserId: string; contacts: CommunicationContact[] };

/** `initialContactId`: open this contact's conversation on load (e.g. from Admin Trips), if it is an eligible contact. */
type Props = Readonly<{ messages: Messages; locale: Locale; state: CommunicationsState; retryHref?: string; initialContactId?: string; }>;

/** How often the open conversation is re-read while the page is visible, so replies appear without reopening it. */
const THREAD_REFRESH_MS = 10_000;

type Thread =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; messages: CommunicationMessage[] };

export function CommunicationsWorkspace({ messages, locale, state, retryHref, initialContactId }: Props) {
  const copy = messages.communicationsPage;
  const ready = state.kind === "ready";
  const [contacts, setContacts] = useState<CommunicationContact[]>(ready ? state.contacts : []);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [thread, setThread] = useState<Thread | null>(null);
  const [draft, setDraft] = useState("");
  const [sendError, setSendError] = useState<CommunicationError | null>(null);
  const [sending, startSending] = useTransition();
  const requestRef = useRef(0);
  const endRef = useRef<HTMLDivElement>(null);

  const roleLabel = (contact: CommunicationContact) => messages.navigation.roles[contact.role];
  const displayName = (contact: CommunicationContact) => contact.name ?? contact.username ?? copy.unnamedContact;
  const visible = useMemo(
    () => contacts.filter((contact) => matchesContactSearch(contact, messages.navigation.roles[contact.role], query)),
    [contacts, query, messages.navigation.roles],
  );
  const conversationCount = contacts.filter((contact) => contact.lastMessageAt !== null).length;
  const selected = contacts.find((contact) => contact.id === selectedId) ?? null;
  const timeFormat = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short" }), [locale]);

  // Opening Communications reads nothing (user decision 2026-12-17): a conversation is read, and the
  // Messages badge goes down, only when that conversation is opened.

  const selectedIdRef = useRef(selectedId);
  /** The newest message time already reported to the badges for the open conversation. */
  const lastSeenRef = useRef<string | null>(null);
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [thread]);

  function openContact(contactId: string) {
    if (contactId === selectedId && thread?.status !== "error") return;
    const request = ++requestRef.current;
    setSelectedId(contactId);
    setThread({ status: "loading" });
    setSendError(null);
    setDraft("");
    void loadCommunicationThread(contactId).then(
      (result) => {
        if (request !== requestRef.current) return;
        setThread(result.ok ? { status: "ready", messages: result.messages } : { status: "error" });
        // Opening the conversation read its messages (on the server): the badges update now, not at the next pulse.
        if (result.ok) lastSeenRef.current = result.messages[result.messages.length - 1]?.createdAt ?? null;
        if (result.ok && result.messages.some((message) => message.senderId !== currentUserId)) void pulseNow();
      },
      () => {
        if (request === requestRef.current) setThread({ status: "error" });
      },
    );
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || thread?.status !== "ready" || sending) return;
    const body = draft.trim();
    if (!body || body.length > MESSAGE_MAX_LENGTH) {
      setSendError("invalid");
      return;
    }
    const contactId = selected.id;
    startSending(async () => {
      const result = await sendCommunicationMessage(contactId, body).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) {
        setSendError(result.error);
        return;
      }
      setSendError(null);
      setDraft("");
      setThread((current) => (current?.status === "ready" && contactId === selectedIdRef.current
        ? { status: "ready", messages: [...current.messages, result.message] }
        : current));
      setContacts((current) => {
        const updated = current.map((contact) => contact.id === contactId
          ? { ...contact, lastMessage: result.message.body.slice(0, 200), lastMessageAt: result.message.createdAt, lastMessageMine: true }
          : contact);
        const moved = updated.find((contact) => contact.id === contactId);
        return moved ? [moved, ...updated.filter((contact) => contact.id !== contactId)] : updated;
      });
    });
  }

  // Re-read the open conversation while the page is visible, so the other person's replies appear.
  const threadReady = thread?.status === "ready";
  const currentUserId = ready ? state.currentUserId : null;
  useEffect(() => {
    if (!selectedId || !threadReady) return;
    const contactId = selectedId;
    let inFlight = false;
    const refresh = () => {
      if (inFlight || document.visibilityState !== "visible") return;
      inFlight = true;
      const request = requestRef.current;
      void loadCommunicationThread(contactId).then(
        (result) => {
          inFlight = false;
          if (!result.ok || request !== requestRef.current || contactId !== selectedIdRef.current) return;
          const latest = result.messages[result.messages.length - 1];
          setThread((current) => {
            if (current?.status !== "ready") return current;
            const last = (list: CommunicationMessage[]) => list[list.length - 1]?.id;
            return current.messages.length === result.messages.length && last(current.messages) === last(result.messages)
              ? current
              : { status: "ready", messages: result.messages };
          });
          // A new message from the contact, read because the conversation is open and visible: update the badges.
          if (latest && latest.senderId !== currentUserId && latest.createdAt !== lastSeenRef.current) {
            lastSeenRef.current = latest.createdAt;
            void pulseNow();
          }
          if (latest) {
            setContacts((current) => current.map((contact) => contact.id === contactId && contact.lastMessageAt !== latest.createdAt
              ? { ...contact, lastMessage: latest.body.slice(0, 200), lastMessageAt: latest.createdAt, lastMessageMine: latest.senderId === currentUserId }
              : contact));
          }
        },
        () => { inFlight = false; },
      );
    };
    const timer = window.setInterval(refresh, THREAD_REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    // A new message here, seen by the notification pulse first: load it now (read at once, badge lowered).
    setViewingConversation(contactId);
    const stopListening = onConversationActivity(refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
      setViewingConversation(null);
      stopListening();
    };
  }, [selectedId, threadReady, currentUserId]);

  // Open the requested conversation once, when that person is in the eligible list.
  const openedInitial = useRef(false);
  useEffect(() => {
    if (openedInitial.current || !initialContactId || !contacts.some((contact) => contact.id === initialContactId)) return;
    openedInitial.current = true;
    openContact(initialContactId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once for the initial contact
  }, [initialContactId, contacts]);

  const canWrite = selected !== null && thread?.status === "ready";

  return (
    <>
      <DashboardHeader
        title={messages.navigation.adminPages.communications}
        description={copy.description}
        messages={messages}
        showControls={false}
        showHeaderImage={false}
        action={state.kind === "error" && state.reason === "notConfigured" ? <span className="status tone-neutral">{copy.sourcePending}</span> : undefined}
      />
      <section className="communications-layout" aria-label={copy.title}>
        <aside className="panel communications-list-panel" aria-labelledby="communications-list-title">
          <header className="panel-head">
            <div className="panel-title">
              <h2 id="communications-list-title">{copy.title}</h2>
              <p>{copy.listDescription}</p>
            </div>
            <span className="status tone-brand communications-count" aria-label={copy.conversationCount.replace("{count}", String(conversationCount))}>{conversationCount}</span>
          </header>
          <div className="communications-search-wrap">
            <label className="search-control communications-search">
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></svg>
              <span className="sr-only">{copy.searchLabel}</span>
              <input type="search" placeholder={copy.searchPlaceholder} value={query} onChange={(event) => setQuery(event.target.value)} disabled={!ready} />
            </label>
          </div>
          {state.kind === "loading" ? (
            <ListMessage role="status" busy title={copy.loading} />
          ) : state.kind === "error" ? (
            <ListMessage
              role={state.reason === "viewOnly" ? "status" : "alert"}
              title={state.reason === "viewOnly" ? messages.viewAs.communicationsTitle : state.reason === "forbidden" ? copy.forbidden : copy.loadErrorTitle}
              description={state.reason === "viewOnly" ? messages.viewAs.communicationsDescription : state.reason === "notConfigured" ? copy.notConfiguredDescription : state.reason === "unavailable" ? copy.loadErrorDescription : undefined}
              action={state.reason === "unavailable" ? <a className="btn secondary" href={retryHref ?? `/communications`}>{copy.retry}</a> : undefined}
            />
          ) : contacts.length === 0 ? (
            <ListMessage title={copy.noConversationsTitle} description={copy.noConversationsDescription} />
          ) : visible.length === 0 ? (
            <ListMessage role="status" title={copy.noSearchResults} />
          ) : (
            <ul className="communications-contacts">
              {visible.map((contact) => (
                <li key={contact.id}>
                  <button
                    type="button"
                    className="communications-contact"
                    aria-current={contact.id === selectedId ? "true" : undefined}
                    onClick={() => openContact(contact.id)}
                  >
                    <span className="communications-contact-avatar" aria-hidden="true">{displayName(contact).trim().charAt(0)}</span>
                    <span className="communications-contact-body">
                      <span className="communications-contact-line">
                        <strong>{displayName(contact)}</strong>
                        {contact.lastMessageAt ? <time dateTime={contact.lastMessageAt} suppressHydrationWarning>{timeFormat.format(new Date(contact.lastMessageAt))}</time> : null}
                      </span>
                      <span className="communications-contact-role">{roleLabel(contact)}</span>
                      <span className="communications-contact-preview">
                        {contact.lastMessage !== null ? `${contact.lastMessageMine ? copy.youPrefix : ""}${contact.lastMessage}` : copy.startConversation}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </aside>

        <section className="panel communications-thread-panel" aria-labelledby="communications-thread-title">
          <header className="panel-head communications-thread-head">
            <div className="panel-title">
              <h2 id="communications-thread-title">{selected ? displayName(selected) : copy.threadTitle}</h2>
              <p>{selected ? roleLabel(selected) : copy.threadDescription}</p>
            </div>
          </header>
          {selected && thread?.status === "ready" && thread.messages.length > 0 ? (
            <div className="communications-messages" role="log" aria-live="polite" aria-labelledby="communications-thread-title">
              {thread.messages.map((message) => {
                const mine = ready && message.senderId === state.currentUserId;
                return (
                  <div key={message.id} className={`communications-message${mine ? " is-mine" : ""}`}>
                    <p>{message.body}</p>
                    <time dateTime={message.createdAt} suppressHydrationWarning>{timeFormat.format(new Date(message.createdAt))}</time>
                  </div>
                );
              })}
              <div ref={endRef} />
            </div>
          ) : (
            <div className="communications-thread-empty" role={thread?.status === "error" ? "alert" : "status"} aria-busy={thread?.status === "loading" || undefined}>
              <span className="communications-empty-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24"><path d="M20 11.5a7.5 7.5 0 0 1-8 7.5 8.8 8.8 0 0 1-3.5-.7L4 20l1.2-3.5A7.2 7.2 0 0 1 4 12a7.5 7.5 0 0 1 8-7.5 7.5 7.5 0 0 1 8 7Z" /><path d="M8 12h.01M12 12h.01M16 12h.01" /></svg>
              </span>
              {!selected ? (
                <><strong>{copy.noThreadTitle}</strong><p>{copy.noThreadDescription}</p></>
              ) : thread?.status === "loading" ? (
                <strong>{copy.threadLoading}</strong>
              ) : thread?.status === "error" ? (
                <>
                  <strong>{copy.threadLoadError}</strong>
                  <button className="btn secondary" type="button" onClick={() => openContact(selected.id)}>{copy.retry}</button>
                </>
              ) : (
                <><strong>{copy.noMessagesTitle}</strong><p>{copy.noMessagesDescription}</p></>
              )}
            </div>
          )}
          {sendError ? (
            <p className="communications-send-error" role="alert">
              {sendError === "invalid" ? copy.invalidMessage : sendError === "forbidden" ? copy.forbidden : copy.sendFailed}
            </p>
          ) : null}
          <form className="communications-composer" role="group" aria-label={copy.composerLabel} onSubmit={send}>
            <input
              className="input"
              type="text"
              placeholder={copy.composerPlaceholder}
              disabled={!canWrite}
              aria-label={copy.composerLabel}
              value={draft}
              maxLength={MESSAGE_MAX_LENGTH}
              onChange={(event) => setDraft(event.target.value)}
            />
            <button
              className="btn primary communications-send"
              type="submit"
              disabled={!canWrite || sending || draft.trim() === ""}
              aria-busy={sending || undefined}
              aria-label={copy.sendMessage}
              title={copy.sendMessage}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m4 12 16-8-5 16-3-6-8-2Z" /><path d="m12 14 4-5" /></svg>
            </button>
          </form>
        </section>
      </section>
    </>
  );
}

function ListMessage({ title, description, action, role, busy }: Readonly<{ title: string; description?: string; action?: ReactNode; role?: "status" | "alert"; busy?: boolean }>) {
  return (
    <div className="empty-state centered communications-list-empty" role={role} aria-busy={busy || undefined}>
      <strong>{title}</strong>
      {description ? <p>{description}</p> : null}
      {action}
    </div>
  );
}
