"use client";

import { Avatar } from "@/components/people/avatar";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useTransition, type ClipboardEvent, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { loadContacts, loadThread, loadThreadSince, sendTextTo } from "@/components/communications/chat-api";
import { liveState } from "@/components/layout/live-connection";
import { useLiveUpdates } from "@/components/layout/live-updates";
import { onConversationActivity, onMessagesArrived, pulseNow, setViewingConversation } from "@/components/layout/notification-pulse";
import {
  addMessages, ATTACHMENT_MAX_BYTES, markReadUpTo, matchesContactSearch, MESSAGE_MAX_LENGTH, VOICE_MESSAGE_MAX_SECONDS,
  type CommunicationContact, type CommunicationError, type CommunicationMessage, type QuotedMessage,
} from "@/features/communications/model";
import { useVoiceRecorder, voiceClock } from "@/components/media/use-voice-recorder";
import { MicIcon, StopIcon, TrashIcon } from "@/components/media/voice-icons";
import { CameraCapture, cameraSupported, type CameraProblem } from "@/components/media/camera-capture";
import { compressImage } from "@/components/media/compress-image";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { Card } from "@/components/layout/card";
import { useClock } from "@/components/layout/use-clock";
import { useToast } from "@/components/fleet/toast";
import { AttachIcon, BackArrowIcon, CloseIcon, PhotoIcon, PinIcon } from "@/components/communications/chat-icons";
import { ForwardDialog } from "@/components/communications/forward-dialog";
import { LocationDialog } from "@/components/communications/location-dialog";
import { dayLabel, MessageList, QuoteText, summaryOf, type OutgoingMessage } from "@/components/communications/message-list";
import { locationMessage } from "@/features/communications/text";
import { FEED_TIME_ZONE, feedPeriod } from "@/features/notifications/model";

export type CommunicationsState =
  | { kind: "loading" }
  | { kind: "error"; reason: "forbidden" | "notConfigured" | "unavailable" | "viewOnly" }
  | { kind: "ready"; currentUserId: string; contacts: CommunicationContact[]; threadFeatures: boolean };

/** `initialContactId`: open this contact's conversation on load (e.g. from Admin Trips), if it is an eligible contact. */
type Props = Readonly<{ messages: Messages; locale: Locale; state: CommunicationsState; retryHref?: string; initialContactId?: string; }>;

/** The open conversation is read at once when it changes (live updates). Timer without a live connection, and with one. */
const THREAD_REFRESH_MS = 10_000;
const THREAD_LIVE_MS = 180_000;
/** Attachment links are signed for an hour (server ATTACHMENT_URL_SECONDS): an open thread re-reads them well before that. */
const ATTACHMENT_RESIGN_MS = 40 * 60_000;
/** Image types the server accepts (checked again there from the file's bytes). */
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

/** Sends one image or voice recording with optional text (multipart route; text-only messages use `sendTextTo`). */
async function sendAttachment(contactId: string, body: string, file: Blob, replyTo: string | null): Promise<{ ok: true; message: CommunicationMessage } | { ok: false; error: CommunicationError }> {
  const form = new FormData();
  form.set("contactId", contactId);
  form.set("body", body);
  if (replyTo) form.set("replyTo", replyTo);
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

const currentTime = () => Date.now();

/** What the reader would notice: new messages, and messages the contact has read since. */
const threadState = (list: readonly CommunicationMessage[]) => `${list.length}:${list[list.length - 1]?.id}:${list.filter((message) => message.read).length}`;

/** The newly read thread, keeping the file links already in use (no re-download) unless they are near their expiry. */
function mergeThread(current: readonly CommunicationMessage[], next: readonly CommunicationMessage[], resign: boolean): CommunicationMessage[] {
  if (resign) return [...next];
  const known = new Map(current.map((message) => [message.id, message.attachment]));
  return next.map((message) => {
    const attachment = known.get(message.id);
    return attachment?.url ? { ...message, attachment } : message;
  });
}

/** Phones and tablets: Enter starts a new line and the send button sends. With a keyboard, Enter sends and Shift+Enter starts a line. */
const touchKeyboard = () => window.matchMedia("(pointer: coarse)").matches;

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
  const contactsRequestRef = useRef(0);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  /** Unsent text of the other conversations, restored when they are opened again. */
  const draftsRef = useRef(new Map<string, string>());
  const [outgoing, setOutgoing] = useState<readonly OutgoingMessage[]>([]);
  const outgoingRef = useRef(outgoing);
  useEffect(() => { outgoingRef.current = outgoing; }, [outgoing]);
  /** Text messages go out one after the other, in the order written. */
  const sendQueue = useRef<Promise<void>>(Promise.resolve());
  /** Messages this tab sent or already shows: a live update about one of them needs no read. */
  const knownMessages = useRef(new Set<string>());
  const threadRef = useRef(thread);
  useEffect(() => {
    threadRef.current = thread;
    if (thread?.status === "ready") for (const message of thread.messages) knownMessages.current.add(message.id);
  }, [thread]);
  const [reply, setReply] = useState<QuotedMessage | null>(null);
  const [forwarding, setForwarding] = useState<CommunicationMessage | null>(null);
  const [locationOpen, setLocationOpen] = useState(false);
  const { show: showToast, node: toast } = useToast();
  const now = useClock(60_000);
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
  const preview = (contact: CommunicationContact) => summaryOf({ body: contact.lastMessage ?? "", kind: contact.lastMessageKind }, copy);
  const displayName = (contact: CommunicationContact) => contact.name ?? contact.username ?? copy.unnamedContact;
  const visible = useMemo(
    () => contacts.filter((contact) => (roleFilter === "all" || contact.role === roleFilter)
      && matchesContactSearch(contact, messages.navigation.roles[contact.role], query)),
    [contacts, query, roleFilter, messages.navigation.roles],
  );
  const availableRoles = useMemo(() => [...new Set(contacts.map((contact) => contact.role))], [contacts]);
  const conversationCount = contacts.filter((contact) => contact.lastMessageAt !== null).length;
  const selected = contacts.find((contact) => contact.id === selectedId) ?? null;
  const timeFormat = useMemo(() => new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: FEED_TIME_ZONE }), [locale]);
  /** The time today, then "Yesterday", then the date. */
  const listTime = (at: number) => (feedPeriod(at, now) === "today" ? timeFormat.format(at) : dayLabel(at, now, locale, "short"));

  // Opening Communications reads nothing (user decision 2026-12-17): a conversation is read, and the
  // Messages badge goes down, only when that conversation is opened.

  const selectedIdRef = useRef(selectedId);
  /** The newest message time already reported to the badges for the open conversation. */
  const lastSeenRef = useRef<string | null>(null);
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  // The field grows with its lines, up to the CSS maximum height.
  useLayoutEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${input.scrollHeight}px`;
  }, [draft, selectedId, image, recorder.state]);

  async function refreshContacts() {
    const request = ++contactsRequestRef.current;
    const next = await loadContacts();
    // Only the newest answer counts.
    if (next && request === contactsRequestRef.current) setContacts(next.map((contact) => (contact.id === selectedIdRef.current ? { ...contact, unreadCount: 0 } : contact)));
  }

  /** One contact read again (a message came or went): it moves to the top. */
  async function refreshContact(contactId: string) {
    if (!contacts.some((contact) => contact.id === contactId)) return refreshContacts();
    const next = (await loadContacts(contactId))?.find((contact) => contact.id === contactId);
    if (!next) return;
    setContacts((current) => {
      const avatarUrl = current.find((contact) => contact.id === contactId)?.avatarUrl ?? null;
      return [{ ...next, avatarUrl, unreadCount: contactId === selectedIdRef.current ? 0 : next.unreadCount }, ...current.filter((contact) => contact.id !== contactId)];
    });
  }

  // Messages in other conversations: the list shows them (order, preview, unread count) without a reload.
  // (With a live connection, the change itself says which contact.)
  useEffect(() => onMessagesArrived(() => { if (liveState() !== "live") void refreshContacts(); }), []);

  /** Shows a message as its conversation's latest, at the top of the list. */
  function showAsLatest(contactId: string, message: CommunicationMessage) {
    setContacts((current) => {
      const contact = current.find((entry) => entry.id === contactId);
      if (!contact || contact.lastMessageAt === message.createdAt) return current;
      const updated = { ...contact, lastMessage: message.body.slice(0, 200), lastMessageAt: message.createdAt, lastMessageMine: message.senderId === (ready ? state.currentUserId : null), lastMessageKind: message.attachment?.kind ?? null };
      return [updated, ...current.filter((entry) => entry.id !== contactId)];
    });
  }

  /** Adds a sent message to the open conversation (the periodic refresh may have brought it already). */
  function addToThread(contactId: string, message: CommunicationMessage) {
    knownMessages.current.add(message.id);
    setThread((current) => (current?.status === "ready" && contactId === selectedIdRef.current && !current.messages.some((entry) => entry.id === message.id)
      ? { status: "ready", messages: [...current.messages, message] }
      : current));
    showAsLatest(contactId, message);
  }

  /** Text shows in the conversation at once; it is marked as not sent if the server refuses it. */
  function sendText(contactId: string, body: string, replyTo: QuotedMessage | null) {
    deliver({ id: crypto.randomUUID(), contactId, body, createdAt: new Date().toISOString(), replyTo, failed: false });
  }

  function deliver(message: OutgoingMessage) {
    setOutgoing((current) => [...current.filter((entry) => entry.id !== message.id), { ...message, failed: false }]);
    sendQueue.current = sendQueue.current.then(async () => {
      const result = await sendTextTo(message.contactId, message.body, message.replyTo?.id ?? null);
      if (!result.ok) {
        setOutgoing((current) => current.map((entry) => (entry.id === message.id ? { ...entry, failed: true } : entry)));
        return;
      }
      setOutgoing((current) => current.filter((entry) => entry.id !== message.id));
      addToThread(message.contactId, { ...result.message, replyTo: message.replyTo });
    });
  }

  function startReply(message: CommunicationMessage) {
    setReply({ id: message.id, senderId: message.senderId, body: message.body.slice(0, 200), kind: message.attachment?.kind ?? null });
    inputRef.current?.focus();
  }

  function copyText(text: string) {
    void navigator.clipboard?.writeText(text).then(() => showToast(copy.copied), () => {});
  }

  function closeContact() {
    if (selectedId) draftsRef.current.set(selectedId, draft);
    requestRef.current++;
    setSelectedId(null);
    setThread(null);
    setReply(null);
    setSendError(null);
    clearAttachments();
  }

  function openContact(contactId: string) {
    if (contactId === selectedId && thread?.status !== "error") return;
    const request = ++requestRef.current;
    if (selectedId && selectedId !== contactId) draftsRef.current.set(selectedId, draft);
    setSelectedId(contactId);
    setReply(null);
    setContacts((current) => current.map((contact) => (contact.id === contactId && contact.unreadCount > 0 ? { ...contact, unreadCount: 0 } : contact)));
    setThread({ status: "loading" });
    setSendError(null);
    if (selectedId !== contactId) setDraft(draftsRef.current.get(contactId) ?? "");
    clearAttachments();
    void loadThread(contactId).then(
      (result) => {
        if (request !== requestRef.current) return;
        loadedAtRef.current = Date.now();
        setThread(result.ok ? { status: "ready", messages: result.messages } : { status: "error" });
        // Opening the conversation read its messages (on the server): the badges update now, not at the next pulse.
        if (result.ok) lastSeenRef.current = result.messages[result.messages.length - 1]?.createdAt ?? null;
        if (result.ok && liveState() !== "live" && result.messages.some((message) => message.senderId !== currentUserId)) void pulseNow(["message"]);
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
    if (!file) {
      setSendError(null);
      setDraft("");
      setReply(null);
      sendText(contactId, body, reply);
      return;
    }
    startSending(async () => {
      const result = await sendAttachment(contactId, body, file, reply?.id ?? null);
      if (!result.ok) {
        setSendError(result.error);
        return;
      }
      setSendError(null);
      if (contactId === selectedIdRef.current) {
        // A voice message leaves the text being written alone.
        if (!voice) setDraft("");
        setReply(null);
        clearAttachments();
      }
      addToThread(contactId, { ...result.message, replyTo: reply });
    });
  }

  function onComposerKey(event: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Escape" && reply) return setReply(null);
    // An Enter that confirms a word in an input method is not a send.
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || touchKeyboard()) return;
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  }

  function onComposerPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const file = [...event.clipboardData.files].find((entry) => IMAGE_TYPES.includes(entry.type));
    if (!file) return;
    event.preventDefault();
    void pickImage(file);
  }

  // The open conversation: a change adds just the new messages; ticks come with the change itself.
  const threadReady = thread?.status === "ready";
  const currentUserId = ready ? state.currentUserId : null;
  /** Reads what changed since the newest message shown; now and then the whole thread, for new file links. */
  async function refreshThread() {
    const contactId = selectedIdRef.current;
    const shown = threadRef.current;
    if (!contactId || shown?.status !== "ready" || !currentUserId) return;
    const request = requestRef.current;
    const stale = () => request !== requestRef.current || contactId !== selectedIdRef.current;
    // File links are renewed well before they expire.
    const startedAt = currentTime();
    const resign = startedAt - loadedAtRef.current > ATTACHMENT_RESIGN_MS;
    const last = shown.messages[shown.messages.length - 1];
    const change = resign || !last ? null : await loadThreadSince(contactId, last.createdAt);
    if (stale() || (change && !change.ok)) return;
    let apply: (current: CommunicationMessage[]) => CommunicationMessage[];
    let latest: CommunicationMessage | undefined;
    if (change?.ok && change.update) {
      const { contactReadAt } = change.update;
      // A text still being sent is shown already; its own answer replaces it.
      const arrived = change.update.messages.filter((message) => message.senderId !== currentUserId || !outgoingRef.current.some((sent) => sent.contactId === contactId && sent.body === message.body));
      apply = (current) => markReadUpTo(addMessages(current, arrived), currentUserId, contactReadAt);
      latest = arrived[arrived.length - 1];
    } else {
      const whole = await loadThread(contactId);
      if (stale() || !whole.ok) return;
      if (resign) loadedAtRef.current = startedAt;
      apply = (current) => (!resign && threadState(current) === threadState(whole.messages) ? current : mergeThread(current, whole.messages, resign));
      latest = whole.messages[whole.messages.length - 1];
    }
    setThread((current) => {
      if (current?.status !== "ready") return current;
      const next = apply(current.messages);
      return next === current.messages ? current : { status: "ready", messages: next };
    });
    if (!latest) return;
    // Read here because the conversation is open and visible. Without a live connection the badges are told by hand.
    if (latest.senderId !== currentUserId && latest.createdAt !== lastSeenRef.current) {
      lastSeenRef.current = latest.createdAt;
      if (liveState() !== "live") void pulseNow(["message"]);
    }
    showAsLatest(contactId, latest);
  }

  // A new message here, seen by the notification pulse first (no live connection): load it now.
  const refreshThreadRef = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => { refreshThreadRef.current = refreshThread; });
  useEffect(() => {
    if (!selectedId || !threadReady) return;
    setViewingConversation(selectedId);
    const stop = onConversationActivity(() => { if (liveState() !== "live") void refreshThreadRef.current?.(); });
    return () => {
      setViewingConversation(null);
      stop();
    };
  }, [selectedId, threadReady]);

  useLiveUpdates(["messages"], async (signals) => {
    if (signals === null) return refreshThread();
    const news = signals.filter((signal) => signal.chat?.event === "new");
    // A message of this tab is shown by its own answer; it is not asked for again.
    if (news.some((signal) => signal.chat?.by === currentUserId?.toLowerCase())) await sendQueue.current;
    if (news.some((signal) => !signal.chat?.message || !knownMessages.current.has(signal.chat.message))) await refreshThread();
  }, {
    enabled: ready && threadReady,
    match: (signal) => !signal.chat || (signal.chat.event === "new" && signal.chat.contact === selectedId?.toLowerCase()),
    minGapMs: 0,
    baseMs: THREAD_REFRESH_MS,
    liveMs: THREAD_LIVE_MS,
  });

  // The rest of the list, and read marks: from the change itself, or one contact read again.
  useLiveUpdates(["messages"], async (signals) => {
    if (signals === null || signals.some((signal) => !signal.chat)) return refreshContacts();
    const news = new Set<string>();
    for (const { chat } of signals) {
      if (!chat) continue;
      if (chat.event === "read" && chat.by === currentUserId?.toLowerCase()) {
        // Read on another device or tab.
        setContacts((current) => (current.some((contact) => contact.id === chat.contact && contact.unreadCount > 0)
          ? current.map((contact) => (contact.id === chat.contact ? { ...contact, unreadCount: 0 } : contact)) : current));
      } else if (chat.event === "read" && chat.contact === selectedIdRef.current && currentUserId) {
        setThread((current) => {
          if (current?.status !== "ready") return current;
          const next = markReadUpTo(current.messages, currentUserId, chat.at);
          return next === current.messages ? current : { status: "ready", messages: next };
        });
      } else if (chat.event === "new" && chat.contact !== selectedIdRef.current) news.add(chat.contact);
    }
    if (signals.some((signal) => signal.chat?.event === "new" && signal.chat.by === currentUserId?.toLowerCase())) await sendQueue.current;
    for (const { chat } of signals) if (chat?.message && knownMessages.current.has(chat.message)) news.delete(chat.contact);
    if (news.size > 3) return refreshContacts();
    await Promise.all([...news].map(refreshContact));
  }, { enabled: ready, minGapMs: 0 });

  // Open the requested conversation once, when that person is in the eligible list.
  const openedInitial = useRef(false);
  useEffect(() => {
    if (openedInitial.current || !initialContactId || !contacts.some((contact) => contact.id === initialContactId)) return;
    openedInitial.current = true;
    openContact(initialContactId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once for the initial contact
  }, [initialContactId, contacts]);

  const features = ready && state.threadFeatures;
  const waiting = outgoing.filter((message) => message.contactId === selectedId);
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
      <section className={`communications-layout chat-layout${selected ? " has-thread" : ""}`} aria-label={copy.title}>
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
                    <Avatar className="communications-contact-avatar" url={contact.avatarUrl} fallback={displayName(contact).trim().charAt(0)} />
                    <span className="communications-contact-body">
                      <span className="communications-contact-line">
                        <strong>{displayName(contact)}</strong>
                        {contact.lastMessageAt ? <time dateTime={contact.lastMessageAt} suppressHydrationWarning>{listTime(Date.parse(contact.lastMessageAt))}</time> : null}
                      </span>
                      <span className="communications-contact-role">{roleLabel(contact)}</span>
                      <span className="communications-contact-line">
                        <span className="communications-contact-preview">
                          {contact.lastMessageAt !== null ? `${contact.lastMessageMine ? copy.youPrefix : ""}${preview(contact)}` : copy.startConversation}
                        </span>
                        {contact.unreadCount > 0 ? <span className="chat-unread" role="img" aria-label={copy.unreadCount.replace("{count}", String(contact.unreadCount))}>{contact.unreadCount > 99 ? "99+" : contact.unreadCount}</span> : null}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}</Card>

        <Card kind="content" className="communications-thread-panel" headClassName="communications-thread-head" lead={selected ? (
            <>
              <button type="button" className="communications-icon-button is-quiet chat-back" onClick={closeContact} aria-label={copy.backToList} title={copy.backToList}><BackArrowIcon /></button>
              <Avatar className="communications-contact-avatar" url={selected.avatarUrl} fallback={displayName(selected).trim().charAt(0)} />
            </>
          ) : undefined} titleId="communications-thread-title" title={selected ? displayName(selected) : copy.threadTitle} description={selected ? roleLabel(selected) : copy.threadDescription} aria-labelledby="communications-thread-title">{selected && ready && thread?.status === "ready" && thread.messages.length + waiting.length > 0 ? (
            <MessageList
              key={selected.id}
              messages={messages}
              locale={locale}
              currentUserId={state.currentUserId}
              contactName={displayName(selected)}
              thread={thread.messages}
              outgoing={waiting}
              now={now}
              features={features}
              onReply={startReply}
              onForward={setForwarding}
              onCopy={copyText}
              onRetry={deliver}
              onDiscard={(message) => setOutgoing((current) => current.filter((entry) => entry.id !== message.id))}
            />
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
              {reply ? (
                <div className="chat-reply-bar">
                  <div className="chat-quote"><QuoteText quoted={reply} name={reply.senderId === currentUserId ? copy.you : displayName(selected)} copy={copy} /></div>
                  <button type="button" className="communications-icon-button is-quiet" onClick={() => setReply(null)} aria-label={copy.cancelReply} title={copy.cancelReply}><CloseIcon /></button>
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
                      <textarea
                        ref={inputRef}
                        className="communications-composer-input"
                        rows={1}
                        dir={draft ? "auto" : undefined}
                        enterKeyHint="enter"
                        placeholder={image ? copy.captionPlaceholder : copy.composerPlaceholder}
                        disabled={!canWrite}
                        aria-label={copy.composerLabel}
                        value={draft}
                        maxLength={MESSAGE_MAX_LENGTH}
                        onChange={(event) => setDraft(event.target.value)}
                        onKeyDown={onComposerKey}
                        onPaste={onComposerPaste}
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
                      {/* One attach button: a photo from the device or the camera, or a location. */}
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
                          <AttachIcon />
                        </button>
                        {photoMenuOpen ? (
                          <div className="communications-photo-menu" role="menu" aria-label={copy.attachImage}>
                            <button type="button" role="menuitem" onClick={chooseFromDevice} autoFocus><PhotoIcon />{copy.photoFromDevice}</button>
                            <button type="button" role="menuitem" onClick={takePhoto}><CameraIcon />{copy.photoFromCamera}</button>
                            <button type="button" role="menuitem" onClick={() => { setPhotoMenuOpen(false); setLocationOpen(true); }}><PinIcon />{copy.locationShare}</button>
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
              <LocationDialog
                open={locationOpen}
                messages={messages}
                onClose={() => setLocationOpen(false)}
                onSend={(point) => {
                  setLocationOpen(false);
                  setReply(null);
                  sendText(selected.id, locationMessage(point), reply);
                }}
              />
            </>
          ) : null}</Card>
      </section>
      <ForwardDialog
        messages={messages}
        message={forwarding}
        summary={forwarding ? summaryOf({ body: forwarding.body, kind: forwarding.attachment?.kind ?? null }, copy) : ""}
        fromContactId={selectedId}
        contacts={contacts}
        displayName={displayName}
        onClose={() => setForwarding(null)}
        onForwarded={(sent, asked) => {
          setForwarding(null);
          for (const { contactId, message } of sent) addToThread(contactId, message);
          showToast((sent.length === asked ? copy.forwarded : copy.forwardPartial).replace("{sent}", String(sent.length)).replace("{total}", String(asked)));
          // One conversation: continue there, as WhatsApp does.
          if (asked === 1 && sent.length === 1) openContact(sent[0].contactId);
        }}
      />
      {toast}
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
