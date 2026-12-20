"use client";

import { useEffect, useMemo, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { loadCommunicationThread, sendCommunicationMessage } from "@/features/communications/actions";
import { onConversationActivity, pulseNow, setViewingConversation } from "@/components/layout/notification-pulse";
import {
  ATTACHMENT_MAX_BYTES, matchesContactSearch, MESSAGE_MAX_LENGTH, VOICE_MESSAGE_MAX_SECONDS,
  type AttachmentKind, type CommunicationContact, type CommunicationError, type CommunicationMessage,
} from "@/features/communications/model";
import { useVoiceRecorder, voiceClock } from "@/components/media/use-voice-recorder";
import { MicIcon, StopIcon, TrashIcon } from "@/components/media/voice-icons";
import { CameraCapture, cameraSupported, type CameraProblem } from "@/components/media/camera-capture";
import { compressImage } from "@/components/media/compress-image";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { Card } from "@/components/layout/card";

export type CommunicationsState =
  | { kind: "loading" }
  | { kind: "error"; reason: "forbidden" | "notConfigured" | "unavailable" | "viewOnly" }
  | { kind: "ready"; currentUserId: string; contacts: CommunicationContact[] };

/** `initialContactId`: open this contact's conversation on load (e.g. from Admin Trips), if it is an eligible contact. */
type Props = Readonly<{ messages: Messages; locale: Locale; state: CommunicationsState; retryHref?: string; initialContactId?: string; }>;

/** How often the open conversation is re-read while the page is visible, so replies appear without reopening it. */
const THREAD_REFRESH_MS = 10_000;
/** Attachment links are signed for an hour (server ATTACHMENT_URL_SECONDS): an open thread re-reads them well before that. */
const ATTACHMENT_RESIGN_MS = 40 * 60_000;
/** Image types the server accepts (checked again there from the file's bytes). */
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

/** Sends one image or voice recording with optional text (multipart route; text-only messages use the server action). */
async function sendAttachment(contactId: string, body: string, file: Blob): Promise<{ ok: true; message: CommunicationMessage } | { ok: false; error: CommunicationError }> {
  const form = new FormData();
  form.set("contactId", contactId);
  form.set("body", body);
  form.set("attachment", file);
  try {
    const response = await fetch("/api/communications/messages", { method: "POST", body: form, credentials: "same-origin" });
    const data = (await response.json().catch(() => null)) as { message?: CommunicationMessage; error?: string } | null;
    if (response.ok && data?.message) return { ok: true, message: data.message };
    const error = data?.error;
    return { ok: false, error: error === "forbidden" || error === "invalid" || error === "tooLarge" ? error : "failed" };
  } catch {
    return { ok: false, error: "failed" };
  }
}

type Thread =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; messages: CommunicationMessage[] };

export function CommunicationsWorkspace({ messages, locale, state, retryHref, initialContactId }: Props) {
  const copy = messages.communicationsPage;
  const ready = state.kind === "ready";
  const [contacts, setContacts] = useState<CommunicationContact[]>(ready ? state.contacts : []);
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<CommunicationContact["role"] | "all">("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [thread, setThread] = useState<Thread | null>(null);
  const [draft, setDraft] = useState("");
  const [sendError, setSendError] = useState<CommunicationError | null>(null);
  const [sending, startSending] = useTransition();
  const [image, setImage] = useState<{ file: File; url: string } | null>(null);
  const [voice, setVoice] = useState<Blob | null>(null);
  const recorder = useVoiceRecorder({ maxSeconds: VOICE_MESSAGE_MAX_SECONDS, onChange: setVoice });
  const fileInputRef = useRef<HTMLInputElement>(null);
  /** Fallback when the browser has no camera preview: the phone opens its camera app for this input. */
  const captureInputRef = useRef<HTMLInputElement>(null);
  const [photoMenuOpen, setPhotoMenuOpen] = useState(false);
  const photoMenuRef = useRef<HTMLDivElement>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [photoNotice, setPhotoNotice] = useState<string | null>(null);
  const [preparingImage, setPreparingImage] = useState(false);
  const requestRef = useRef(0);
  const endRef = useRef<HTMLDivElement>(null);
  /** When the open thread (and its signed attachment links) was last read from the server. */
  const loadedAtRef = useRef(0);

  useEffect(() => () => { if (image) URL.revokeObjectURL(image.url); }, [image]);

  function clearAttachments() {
    setImage(null);
    setPhotoNotice(null);
    setPhotoMenuOpen(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (captureInputRef.current) captureInputRef.current.value = "";
    if (recorder.state !== "idle") recorder.remove();
  }

  /** A chosen or captured image, compressed on the device before it can be sent (global image rule). */
  async function pickImage(file: File | undefined) {
    if (fileInputRef.current) fileInputRef.current.value = "";
    if (captureInputRef.current) captureInputRef.current.value = "";
    if (!file) return;
    setPhotoNotice(null);
    if (!IMAGE_TYPES.includes(file.type)) return setPhotoNotice(copy.attachmentInvalid);
    const contactId = selectedIdRef.current;
    setPreparingImage(true);
    const compressed = await compressImage(file).catch(() => null);
    setPreparingImage(false);
    if (contactId !== selectedIdRef.current) return; // another conversation was opened meanwhile
    if (!compressed) return setPhotoNotice(copy.attachmentInvalid);
    if (compressed.size > ATTACHMENT_MAX_BYTES) return setPhotoNotice(copy.attachmentTooLarge);
    if (recorder.state !== "idle") recorder.remove();
    setSendError(null);
    setImage({ file: compressed, url: URL.createObjectURL(compressed) });
  }

  function chooseFromDevice() {
    setPhotoMenuOpen(false);
    fileInputRef.current?.click();
  }

  function takePhoto() {
    setPhotoMenuOpen(false);
    setPhotoNotice(null);
    // Checked inside this click, so the fallback input may still open (browsers need a user gesture).
    if (cameraSupported()) setCameraOpen(true);
    else captureInputRef.current?.click();
  }

  function onCameraProblem(problem: CameraProblem) {
    setPhotoNotice(problem === "denied" ? copy.cameraDenied : copy.cameraUnavailable);
  }

  // The photo menu closes on Escape or a click outside it.
  useEffect(() => {
    if (!photoMenuOpen) return;
    const onPointer = (event: PointerEvent) => {
      if (!photoMenuRef.current?.contains(event.target as Node)) setPhotoMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setPhotoMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [photoMenuOpen]);

  const roleLabel = (contact: CommunicationContact) => messages.navigation.roles[contact.role];
  const kindLabel = (kind: AttachmentKind) => (kind === "image" ? copy.imageLabel : copy.voiceLabel);
  const preview = (contact: CommunicationContact) => [contact.lastMessageKind ? kindLabel(contact.lastMessageKind) : null, contact.lastMessage || null].filter(Boolean).join(" · ");
  const displayName = (contact: CommunicationContact) => contact.name ?? contact.username ?? copy.unnamedContact;
  const visible = useMemo(
    () => contacts.filter((contact) => (roleFilter === "all" || contact.role === roleFilter)
      && matchesContactSearch(contact, messages.navigation.roles[contact.role], query)),
    [contacts, query, roleFilter, messages.navigation.roles],
  );
  const availableRoles = useMemo(() => [...new Set(contacts.map((contact) => contact.role))], [contacts]);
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
    clearAttachments();
    void loadCommunicationThread(contactId).then(
      (result) => {
        if (request !== requestRef.current) return;
        loadedAtRef.current = Date.now();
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
    if (!selected || thread?.status !== "ready" || sending || recorder.state === "recording") return;
    const body = voice ? "" : draft.trim();
    const file = voice ?? image?.file ?? null;
    if ((!body && !file) || body.length > MESSAGE_MAX_LENGTH) {
      setSendError("invalid");
      return;
    }
    if (file && file.size > ATTACHMENT_MAX_BYTES) {
      setSendError("tooLarge");
      return;
    }
    const contactId = selected.id;
    startSending(async () => {
      const result = file
        ? await sendAttachment(contactId, body, file)
        : await sendCommunicationMessage(contactId, body).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) {
        setSendError(result.error);
        return;
      }
      setSendError(null);
      setDraft("");
      if (contactId === selectedIdRef.current) clearAttachments();
      setThread((current) => (current?.status === "ready" && contactId === selectedIdRef.current
        ? { status: "ready", messages: [...current.messages, result.message] }
        : current));
      setContacts((current) => {
        const updated = current.map((contact) => contact.id === contactId
          ? { ...contact, lastMessage: result.message.body.slice(0, 200), lastMessageAt: result.message.createdAt, lastMessageMine: true, lastMessageKind: result.message.attachment?.kind ?? null }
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
          // Unchanged threads keep their links (no re-download), until the links near their expiry.
          const resign = Date.now() - loadedAtRef.current > ATTACHMENT_RESIGN_MS;
          setThread((current) => {
            if (current?.status !== "ready") return current;
            const last = (list: CommunicationMessage[]) => list[list.length - 1]?.id;
            if (!resign && current.messages.length === result.messages.length && last(current.messages) === last(result.messages)) return current;
            loadedAtRef.current = Date.now();
            return { status: "ready", messages: result.messages };
          });
          // A new message from the contact, read because the conversation is open and visible: update the badges.
          if (latest && latest.senderId !== currentUserId && latest.createdAt !== lastSeenRef.current) {
            lastSeenRef.current = latest.createdAt;
            void pulseNow();
          }
          if (latest) {
            setContacts((current) => current.map((contact) => contact.id === contactId && contact.lastMessageAt !== latest.createdAt
              ? { ...contact, lastMessage: latest.body.slice(0, 200), lastMessageAt: latest.createdAt, lastMessageMine: latest.senderId === currentUserId, lastMessageKind: latest.attachment?.kind ?? null }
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
        <Card as="aside" kind="content" className="communications-list-panel" titleId="communications-list-title" title={copy.title} description={copy.listDescription} actions={<span className="status tone-brand communications-count" aria-label={copy.conversationCount.replace("{count}", String(conversationCount))}>{conversationCount}</span>} aria-labelledby="communications-list-title"><div className="communications-search-wrap communications-list-tools">
            <label className="search-control communications-search">
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></svg>
              <span className="sr-only">{copy.searchLabel}</span>
              <input type="search" placeholder={copy.searchPlaceholder} value={query} onChange={(event) => setQuery(event.target.value)} disabled={!ready} />
            </label>
            <label className="communications-role-filter">
              <span className="sr-only">{copy.roleFilter}</span>
              <select value={roleFilter} onChange={(event) => setRoleFilter(event.target.value as CommunicationContact["role"] | "all")} disabled={!ready}>
                <option value="all">{copy.allRoles}</option>
                {availableRoles.map((role) => <option key={role} value={role}>{messages.navigation.roles[role]}</option>)}
              </select>
            </label>
          </div>{state.kind === "loading" ? (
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
                        {contact.lastMessageAt !== null ? `${contact.lastMessageMine ? copy.youPrefix : ""}${preview(contact)}` : copy.startConversation}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}</Card>

        <Card kind="content" className="communications-thread-panel" headClassName="communications-thread-head" titleId="communications-thread-title" title={selected ? displayName(selected) : copy.threadTitle} description={selected ? roleLabel(selected) : copy.threadDescription} aria-labelledby="communications-thread-title">{selected && thread?.status === "ready" && thread.messages.length > 0 ? (
            <div className="communications-messages" role="log" aria-live="polite" aria-labelledby="communications-thread-title">
              {thread.messages.map((message, index) => {
                const mine = ready && message.senderId === state.currentUserId;
                const isLast = index === thread.messages.length - 1;
                return (
                  <div key={message.id} className={`communications-message${mine ? " is-mine" : ""}${message.attachment ? " has-attachment" : ""}`}>
                    {message.attachment ? (
                      <MessageAttachment
                        kind={message.attachment.kind}
                        url={message.attachment.url}
                        copy={copy}
                        onImageLoad={isLast ? () => endRef.current?.scrollIntoView({ block: "end" }) : undefined}
                      />
                    ) : null}
                    {message.body ? <p>{message.body}</p> : null}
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
          )}{/* The composer exists only for an open conversation. */}{selected ? (
            <>
              {sendError ? (
                <p className="communications-send-error" role="alert">
                  {sendError === "invalid" ? (image || voice ? copy.attachmentInvalid : copy.invalidMessage) : sendError === "tooLarge" ? copy.attachmentTooLarge : sendError === "forbidden" ? copy.forbidden : copy.sendFailed}
                </p>
              ) : null}
              {image ? (
                <div className="communications-attachment-preview">
                  {/* eslint-disable-next-line @next/next/no-img-element -- local preview of the chosen file (blob: URL) */}
                  <img src={image.url} alt={copy.imageLabel} />
                  <span>{image.file.name}</span>
                  <button type="button" className="communications-icon-button is-quiet" onClick={() => setImage(null)} disabled={sending} aria-label={copy.removeImage} title={copy.removeImage}><TrashIcon /></button>
                </div>
              ) : null}
              {photoNotice ? <p className="communications-send-error" role="status">{photoNotice}</p> : null}
              {recorder.problem ? (
                <p className="communications-send-error" role="status">{recorder.problem === "denied" ? copy.voiceDenied : copy.voiceUnsupported}</p>
              ) : null}
              <form className="communications-composer" role="group" aria-label={copy.composerLabel} onSubmit={send}>
                {/* WhatsApp style: a rounded field (text, attach) and one round button: mic while empty, send once there is something to send. */}
                <div className={`communications-composer-field is-${recorder.state}`}>
                  {recorder.state === "recording" ? (
                    <>
                      <span className="communications-recording" role="status"><span className="communications-recording-dot" aria-hidden="true" />{copy.recording.replace("{time}", voiceClock(recorder.seconds))}</span>
                      <button type="button" className="communications-icon-button is-quiet" onClick={recorder.remove} aria-label={copy.deleteRecording} title={copy.deleteRecording}><TrashIcon /></button>
                    </>
                  ) : recorder.state === "done" ? (
                    <>
                      {recorder.url ? <audio className="communications-composer-audio" controls src={recorder.url} aria-label={copy.recorded.replace("{time}", voiceClock(recorder.seconds))} /> : null}
                      <button type="button" className="communications-icon-button is-quiet" onClick={recorder.remove} disabled={sending} aria-label={copy.deleteRecording} title={copy.deleteRecording}><TrashIcon /></button>
                    </>
                  ) : (
                    <>
                      <input
                        className="communications-composer-input"
                        type="text"
                        placeholder={image ? copy.captionPlaceholder : copy.composerPlaceholder}
                        disabled={!canWrite}
                        aria-label={copy.composerLabel}
                        value={draft}
                        maxLength={MESSAGE_MAX_LENGTH}
                        onChange={(event) => setDraft(event.target.value)}
                      />
                      <input
                        ref={fileInputRef}
                        type="file"
                        accept={IMAGE_TYPES.join(",")}
                        hidden
                        tabIndex={-1}
                        onChange={(event) => void pickImage(event.target.files?.[0])}
                      />
                      <input
                        ref={captureInputRef}
                        type="file"
                        accept={IMAGE_TYPES.join(",")}
                        capture="environment"
                        hidden
                        tabIndex={-1}
                        onChange={(event) => void pickImage(event.target.files?.[0])}
                      />
                      {/* One camera button: choose a photo from the device, or take one with the camera. */}
                      <div className="communications-photo-menu-wrap" ref={photoMenuRef}>
                        <button
                          type="button"
                          className="communications-icon-button is-quiet"
                          onClick={() => setPhotoMenuOpen((value) => !value)}
                          disabled={!canWrite || sending || preparingImage}
                          aria-busy={preparingImage || undefined}
                          aria-haspopup="menu"
                          aria-expanded={photoMenuOpen}
                          aria-label={copy.attachImage}
                          title={copy.attachImage}
                        >
                          <CameraIcon />
                        </button>
                        {photoMenuOpen ? (
                          <div className="communications-photo-menu" role="menu" aria-label={copy.attachImage}>
                            <button type="button" role="menuitem" onClick={chooseFromDevice} autoFocus><ImageIcon />{copy.photoFromDevice}</button>
                            <button type="button" role="menuitem" onClick={takePhoto}><CameraIcon />{copy.photoFromCamera}</button>
                          </div>
                        ) : null}
                      </div>
                    </>
                  )}
                </div>
                {recorder.state === "recording" ? (
                  <button type="button" className="communications-round-button is-recording" onClick={recorder.stop} aria-label={copy.stopRecording} title={copy.stopRecording}><StopIcon /></button>
                ) : recorder.state === "idle" && draft.trim() === "" && !image ? (
                  <button type="button" className="communications-round-button" onClick={() => void recorder.start()} disabled={!canWrite || sending} aria-label={copy.recordVoice} title={copy.recordVoice}><MicIcon /></button>
                ) : (
                  <button
                    className="communications-round-button"
                    type="submit"
                    disabled={!canWrite || sending}
                    aria-busy={sending || undefined}
                    aria-label={copy.sendMessage}
                    title={copy.sendMessage}
                  >
                    <SendIcon />
                  </button>
                )}
              </form>
              <CameraCapture
                open={cameraOpen}
                title={copy.cameraPreview}
                captureLabel={copy.capture}
                cancelLabel={copy.cancelCamera}
                onCapture={(photo) => void pickImage(photo)}
                onClose={() => setCameraOpen(false)}
                onProblem={onCameraProblem}
              />
            </>
          ) : null}</Card>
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

/** Paper plane pointing to the reading direction's end (mirrored in RTL by CSS). */
const SendIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="currentColor"><path d="M3.4 20.4 21 12 3.4 3.6 3.4 10l12.6 2-12.6 2z" /></svg>
);

const CameraIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
);

const ImageIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m21 16-5-5-9 9" /></svg>
);

/** An image (opens full size in a new tab) or a voice recording; a notice when its link could not be made. */
function MessageAttachment({ kind, url, copy, onImageLoad }: Readonly<{ kind: AttachmentKind; url: string | null; copy: Messages["communicationsPage"]; onImageLoad?: () => void }>) {
  if (!url) return <span className="communications-attachment-missing">{copy.attachmentUnavailable}</span>;
  if (kind === "voice") return <audio className="communications-message-audio" controls preload="metadata" src={url} aria-label={copy.voiceLabel} />;
  return (
    <a className="communications-message-image" href={url} target="_blank" rel="noopener noreferrer" aria-label={copy.openImage}>
      {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed storage URL, not optimizable */}
      <img src={url} alt={copy.imageLabel} loading="lazy" onLoad={onImageLoad} />
    </a>
  );
}
