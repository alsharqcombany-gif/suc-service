"use client";

import { isLater, nowOrLater } from "@/features/offline/client/later";
import { Avatar } from "@/components/people/avatar";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, useTransition, type ClipboardEvent, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { loadContactList, loadContacts, loadGroups, loadThread, loadThreadSince, sendTextTo } from "@/components/communications/chat-api";
import { liveState } from "@/components/layout/live-connection";
import { useLiveUpdates } from "@/components/layout/live-updates";
import { onConversationActivity, onMessagesArrived, pulseNow, setViewingConversation } from "@/components/layout/notification-pulse";
import {
  addMessages, ATTACHMENT_MAX_BYTES, hideDeletedQuotes, markReadUpTo, matchesContactSearch, matchesGroupSearch, MESSAGE_MAX_LENGTH, pinnedFirst, VOICE_MESSAGE_MAX_SECONDS,
  type ChatPin, type ChatRef, type CommunicationContact, type CommunicationError, type CommunicationGroup, type CommunicationMessage, type ContactDirectory, type QuotedMessage,
} from "@/features/communications/model";
import { deleteChatMessage, joinChatGroup, setChatArchived, setChatPinned } from "@/features/communications/group-actions";
import { CreateGroupDialog, EditMessageDialog, MembersDialog } from "@/components/communications/group-dialogs";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { useVoiceRecorder, voiceClock } from "@/components/media/use-voice-recorder";
import { VoiceProblem } from "@/components/media/voice-problem";
import { MicIcon, StopIcon, TrashIcon } from "@/components/media/voice-icons";
import { CameraCapture, cameraSupported } from "@/components/media/camera-capture";
import { compressImage } from "@/components/media/compress-image";
import { PhotoPreview } from "@/components/media/photo-preview";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { Card } from "@/components/layout/card";
import { LoadMoreButton, REGISTER_PAGE_SIZE, useLoadMore } from "@/components/layout/load-more";
import { useClock } from "@/components/layout/use-clock";
import { useToast } from "@/components/fleet/toast";
import { ArchiveIcon, AttachIcon, BackArrowIcon, ChatPinIcon, CloseIcon, GroupIcon, NewGroupIcon, PhotoIcon, PinIcon, SidebarIcon } from "@/components/communications/chat-icons";
import { ForwardDialog } from "@/components/communications/forward-dialog";
import { LocationDialog } from "@/components/communications/location-dialog";
import { dayLabel, MessageList, QuoteText, summaryOf, type OutgoingMessage } from "@/components/communications/message-list";
import { locationMessage } from "@/features/communications/text";
import { FEED_TIME_ZONE, feedPeriod } from "@/features/notifications/model";
import { useContentText } from "@/components/i18n/content-text";
import { useOffline } from "@/components/offline/offline-provider";
import { FormDraft } from "@/components/offline/form-draft";
import { useFormError, useRecord } from "@/components/offline/use-local";
import { discardOperation, onApplied, retryOp } from "@/features/offline/client/engine";
import { keepThread, threadHere } from "@/features/offline/client/threads";
import { isUnsent, needsPerson } from "@/features/offline/model";

export type CommunicationsState =
  | { kind: "loading" }
  | { kind: "error"; reason: "forbidden" | "notConfigured" | "unavailable" | "viewOnly" }
  | { kind: "ready"; currentUserId: string; contacts: CommunicationContact[]; directory?: ContactDirectory | null; groups: CommunicationGroup[]; pins?: ChatPin[]; isAdmin: boolean; messagesClosed?: boolean; threadFeatures: boolean };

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
async function sendAttachment(chat: ChatRef, body: string, file: Blob, replyTo: string | null): Promise<{ ok: true; message: CommunicationMessage } | { ok: false; error: CommunicationError }> {
  const form = new FormData();
  form.set(chat.kind === "group" ? "groupId" : "contactId", chat.id);
  form.set("body", body);
  if (replyTo) form.set("replyTo", replyTo);
  form.set("attachment", file);
  try {
    const response = await fetch("/api/communications/messages", { method: "POST", body: form, credentials: "same-origin" });
    const data = (await response.json().catch(() => null)) as { message?: CommunicationMessage; error?: string } | null;
    if (response.ok && data?.message) return { ok: true, message: data.message };
    const error = data?.error;
    return { ok: false, error: error === "forbidden" || error === "invalid" || error === "tooLarge" || error === "messagesClosed" ? error : "failed" };
  } catch {
    return { ok: false, error: "failed" };
  }
}

type Thread =
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; messages: CommunicationMessage[] };

const NO_MESSAGES: readonly CommunicationMessage[] = [];
const currentTime = () => Date.now();

/** What the reader would notice: new messages, messages the contact has read since, and edits or deletes. */
const threadState = (list: readonly CommunicationMessage[]) => `${list.length}:${list[list.length - 1]?.id}:${list.filter((message) => message.read).length}:${list.filter((message) => message.edited).length}:${list.filter((message) => message.deleted).length}`;

/** One row of the list: a person or a group. */
type Entry = Readonly<{ kind: "direct"; contact: CommunicationContact } | { kind: "group"; group: CommunicationGroup }>;
const entryOf = (entry: Entry) => (entry.kind === "direct" ? entry.contact : entry.group);
const activity = (entry: Entry) => {
  const chat = entryOf(entry);
  return Date.parse(chat.lastMessageAt ?? (entry.kind === "group" ? entry.group.createdAt : "")) || 0;
};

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

const LIST_COLLAPSED_KEY = "suc.chat.listCollapsed";
const listCollapsedListeners = new Set<() => void>();
function subscribeListCollapsed(listener: () => void) {
  listCollapsedListeners.add(listener);
  return () => { listCollapsedListeners.delete(listener); };
}
function readListCollapsed() {
  try { return window.localStorage.getItem(LIST_COLLAPSED_KEY) === "1"; } catch { return false; }
}
function toggleList() {
  const next = !readListCollapsed();
  try {
    if (next) window.localStorage.setItem(LIST_COLLAPSED_KEY, "1");
    else window.localStorage.removeItem(LIST_COLLAPSED_KEY);
  } catch {}
  listCollapsedListeners.forEach((listener) => listener());
}

export function CommunicationsWorkspace({ messages, locale, state, retryHref, initialContactId }: Props) {
  const tx = useContentText();
  const copy = messages.communicationsPage;
  const offline = useOffline();
  const record = useRecord();
  const formError = useFormError();
  const online = offline?.state.online ?? true;
  const ready = state.kind === "ready";
  const [contacts, setContacts] = useState<CommunicationContact[]>(ready ? state.contacts : []);
  /** Set while only the opening part of the people was read; the rest are read when asked for (search, filter, "Load more", forward). */
  const [directory, setDirectory] = useState<ContactDirectory | null>(ready ? state.directory ?? null : null);
  const [directoryRead, setDirectoryRead] = useState<"idle" | "pending" | "failed">("idle");
  /** The whole list was asked for: later refreshes read it whole too. */
  const wholeListRef = useRef(directory === null);
  const [groups, setGroups] = useState<CommunicationGroup[]>(ready ? state.groups : []);
  // The reader's pinned chats (2026-12-22): chat id → when pinned. Their own; read with the whole list.
  const [pins, setPins] = useState<ReadonlyMap<string, string>>(() => new Map((ready ? state.pins ?? [] : []).map((pin) => [pin.chatId, pin.pinnedAt])));
  /** Groups an Admin closed: read only when the Archived section is opened. */
  const [closedGroups, setClosedGroups] = useState<CommunicationGroup[] | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  /** The open group's people, by id (senders and system lines). */
  const [threadNames, setThreadNames] = useState<Readonly<Record<string, string>>>({});
  /** Names learnt from opened groups, for the list's previews (a sender may not be in the list yet). */
  const [senderNames, setSenderNames] = useState<Readonly<Record<string, string>>>({});
  const [newGroupOpen, setNewGroupOpen] = useState(false);
  const [membersOpen, setMembersOpen] = useState(false);
  const [editing, setEditing] = useState<CommunicationMessage | null>(null);
  const [confirm, confirmNode] = useConfirm();
  const isAdmin = ready && state.isAdmin;
  const groupIdsRef = useRef(new Set<string>());
  useEffect(() => { groupIdsRef.current = new Set([...groups, ...(closedGroups ?? [])].map((group) => group.id)); }, [groups, closedGroups]);
  /** A contact or a group, by id. */
  const chatOf = (id: string): ChatRef => ({ kind: groupIdsRef.current.has(id) ? "group" : "direct", id });
  const [query, setQuery] = useState("");
  const [roleFilter, setRoleFilter] = useState<CommunicationContact["role"] | "all">("all");
  const [branchFilter, setBranchFilter] = useState<string>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // The list folds to a rail of avatars on wide screens; the choice is kept per browser.
  const listCollapsed = useSyncExternalStore(subscribeListCollapsed, readListCollapsed, () => false);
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
  /** A conversation this device never read can still be written in without a connection. */
  const threadOpen = thread?.status === "ready" || (thread?.status === "error" && record !== null && !online);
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

  function onCameraProblem() {
    setPhotoNotice(copy.cameraUnavailable);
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
  /** Role, then the branch when the contact has one ("Worker · Riyadh"). */
  const roleWithBranch = (contact: CommunicationContact) => (contact.branchName ? `${roleLabel(contact)} · ${tx(contact.branchName)}` : roleLabel(contact));
  const preview = (contact: CommunicationContact) => (contact.lastMessageDeleted ? copy.groupChat.deletedMessage : summaryOf({ body: tx(contact.lastMessage) ?? "", kind: contact.lastMessageKind }, copy));
  const displayName = (contact: CommunicationContact) => contact.name ?? contact.username ?? copy.unnamedContact;
  const allGroups = useMemo(() => [...groups, ...(closedGroups ?? []).filter((closed) => !groups.some((group) => group.id === closed.id))], [groups, closedGroups]);
  const branchMatches = (branchId: string | null) => branchFilter === "all" || (branchFilter === "none" ? branchId === null : branchId === branchFilter);
  /** People and groups together, newest activity first (archived ones only in the Archived section, closed groups there too). */
  const visible = useMemo((): Entry[] => {
    const people: Entry[] = contacts.filter((contact) => contact.archived === showArchived
      && (roleFilter === "all" || contact.role === roleFilter)
      && branchMatches(contact.branchId)
      && matchesContactSearch(contact, messages.navigation.roles[contact.role], query)).map((contact) => ({ kind: "direct", contact }));
    const teams: Entry[] = roleFilter !== "all" ? [] : allGroups.filter((group) => (showArchived ? group.archived || group.closed : !group.archived && !group.closed)
      && branchMatches(group.branchId) && matchesGroupSearch(group, query, tx)).map((group) => ({ kind: "group", group }));
    // Stable: people with no messages keep the server's order (by name) after the rest.
    // Pinned chats on top (the latest pinned first), then by activity.
    return pinnedFirst([...teams, ...people].sort((a, b) => activity(b) - activity(a)), (entry) => entryOf(entry).id, pins);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- branchMatches reads branchFilter
  }, [contacts, allGroups, query, roleFilter, branchFilter, showArchived, messages.navigation.roles, pins]);
  const listPage = useLoadMore(visible, REGISTER_PAGE_SIZE, `${query}|${roleFilter}|${branchFilter}|${showArchived}`);
  // Archived people have a conversation, so they are always here.
  const morePeople = directory !== null && !showArchived;
  const archivedUnread = contacts.filter((contact) => contact.archived && contact.unreadCount > 0).length + groups.filter((group) => group.archived && group.unreadCount > 0).length;
  const contactsById = useMemo(() => new Map(contacts.map((contact) => [contact.id, contact])), [contacts]);
  const availableRoles = useMemo(() => directory?.roles ?? [...new Set(contacts.map((contact) => contact.role))], [contacts, directory]);
  const availableBranches = useMemo(() => {
    const byId = new Map<string, string>();
    for (const branch of directory?.branches ?? []) byId.set(branch.id, tx(branch.name));
    for (const contact of contacts) if (contact.branchId && contact.branchName) byId.set(contact.branchId, tx(contact.branchName));
    for (const group of groups) if (group.branchId && group.branchName) byId.set(group.branchId, tx(group.branchName));
    return [...byId].sort((a, b) => a[1].localeCompare(b[1], locale));
  }, [contacts, directory, groups, locale, tx]);
  const hasUnbranched = directory?.unbranched || contacts.some((contact) => contact.branchId === null);
  const conversationCount = contacts.filter((contact) => contact.lastMessageAt !== null).length + groups.filter((group) => group.isMember).length;
  const selectedContact = contacts.find((contact) => contact.id === selectedId) ?? null;
  const selectedGroup = selectedContact ? null : allGroups.find((group) => group.id === selectedId) ?? null;
  /** The open conversation, person or group, as the header and composer show it. */
  const selected = selectedContact
    ? { id: selectedContact.id, name: displayName(selectedContact), avatarUrl: selectedContact.avatarUrl, description: roleWithBranch(selectedContact), archived: selectedContact.archived }
    : selectedGroup
      ? {
        id: selectedGroup.id, name: tx(selectedGroup.name), avatarUrl: null, archived: selectedGroup.archived,
        description: [copy.groupChat.groupLabel, tx(selectedGroup.branchName), (selectedGroup.memberCount === 1 ? copy.groupChat.memberCount : copy.groupChat.membersCount).replace("{count}", String(selectedGroup.memberCount)), selectedGroup.closed ? copy.groupChat.closedLabel : null].filter(Boolean).join(" · "),
      }
      : null;
  /** An Admin looking at a group it has not joined: name and size only, a Join button instead of the messages. */
  const mustJoin = selectedGroup !== null && !selectedGroup.isMember;
  const groupPreview = (group: CommunicationGroup) => {
    if (group.lastMessageAt === null || !group.isMember) return copy.groupChat.groupLabel;
    if (group.lastMessageDeleted) return copy.groupChat.deletedMessage;
    const mine = group.lastMessageSenderId === currentUserId;
    const sender = mine ? copy.you : (group.lastMessageSenderId && contactsById.get(group.lastMessageSenderId) ? displayName(contactsById.get(group.lastMessageSenderId)!) : senderNames[group.lastMessageSenderId ?? ""] ?? null);
    if (group.lastMessageEvent) {
      const key = ({ created: "eventCreated", joined: "eventJoined", added: "eventAdded", removed: "eventRemoved", left: "eventLeft", auto_removed: "eventAutoRemoved", renamed: "eventRenamed", archived: "eventArchived" } as const)[group.lastMessageEvent];
      return copy.groupChat[key].replace("{actor}", sender ?? copy.groupChat.formerMember).replace(" {target}", "").replace("{target}", "").replace("{name}", tx(group.lastMessage) ?? "").trim();
    }
    const line = summaryOf({ body: tx(group.lastMessage) ?? "", kind: group.lastMessageKind }, copy);
    return sender ? `${sender}: ${line}` : line;
  };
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
    const whole = wholeListRef.current;
    const [list] = await Promise.all([loadContactList(whole), showArchivedRef.current ? refreshClosedGroups() : undefined]);
    // Only the newest answer counts.
    if (request !== contactsRequestRef.current) return;
    if (whole) {
      // Not read: the opening part stays, and asking again tries again.
      if (!list && directory !== null) wholeListRef.current = false;
      setDirectoryRead(list ? "idle" : "failed");
    }
    if (list) setDirectory(list.directory);
    const next = list?.contacts;
    if (list?.pins) setPins(new Map(list.pins.map((pin) => [pin.chatId, pin.pinnedAt])));
    if (next) setContacts((current) => {
      const open = selectedIdRef.current;
      const shown = next.map((contact) => (contact.id === open ? { ...contact, unreadCount: 0 } : contact));
      // The opening part may leave out the open contact (nothing written yet).
      const kept = list.directory && !next.some((contact) => contact.id === open) ? current.filter((contact) => contact.id === open) : [];
      return [...shown, ...kept];
    });
    if (list?.groups) applyGroups(list.groups);
  }

  /** Reads everyone in reach, once: a search, a filter, "Load more" or forwarding needs them. */
  function needEveryone() {
    if (wholeListRef.current) return;
    wholeListRef.current = true;
    setDirectoryRead("pending");
    void refreshContacts();
  }

  /** The groups again (a message, a member or a name changed): one read for all of them. */
  async function refreshGroups() {
    const next = await loadGroups();
    if (!next) return;
    applyGroups(next);
    // Someone not in the opening part wrote in a group: their name is needed for its preview.
    if (!wholeListRef.current && next.some((group) => group.isMember && group.lastMessageSenderId && group.lastMessageSenderId !== currentUserId && !contactsById.has(group.lastMessageSenderId) && !senderNames[group.lastMessageSenderId])) void refreshContacts();
  }

  function applyGroups(next: CommunicationGroup[]) {
    setGroups(next.map((group) => (group.id === selectedIdRef.current ? { ...group, unreadCount: 0 } : group)));
    const open = selectedIdRef.current;
    if (!open || !groupIdsRef.current.has(open) || next.some((group) => group.id === open && group.isMember)) return;
    // The open group left the list: closed by an Admin (still readable, under Archived), or the reader was removed.
    void loadGroups(true).then((closed) => {
      if (closed) setClosedGroups(closed);
      if (open !== selectedIdRef.current || closed?.some((group) => group.id === open && group.isMember)) return;
      requestRef.current++;
      setThread(null);
      // An Admin still sees the group, to join it again.
      setSelectedId(next.some((group) => group.id === open) ? open : null);
    });
  }

  async function refreshClosedGroups() {
    const next = await loadGroups(true);
    if (next) setClosedGroups(next);
  }
  const showArchivedRef = useRef(showArchived);
  useEffect(() => { showArchivedRef.current = showArchived; }, [showArchived]);
  const closedGroupsRef = useRef(closedGroups);
  useEffect(() => { closedGroupsRef.current = closedGroups; }, [closedGroups]);

  function openArchive(next: boolean) {
    setShowArchived(next);
    if (next && closedGroups === null) void refreshClosedGroups();
  }

  /** One contact read again (a message came or went): it moves to the top. */
  async function refreshContact(contactId: string) {
    if (groupIdsRef.current.has(contactId)) return refreshGroups();
    if (!contacts.some((contact) => contact.id === contactId)) return refreshContacts();
    const next = (await loadContacts(contactId))?.find((contact) => contact.id === contactId);
    if (!next) return;
    setContacts((current) => {
      const known = current.find((contact) => contact.id === contactId);
      return [{ ...next, avatarUrl: known?.avatarUrl ?? null, branchId: known?.branchId ?? null, branchName: known?.branchName ?? null, unreadCount: contactId === selectedIdRef.current ? 0 : next.unreadCount }, ...current.filter((contact) => contact.id !== contactId)];
    });
  }

  // Messages in other conversations: the list shows them (order, preview, unread count) without a reload.
  // (With a live connection, the change itself says which contact.)
  const refreshContactsRef = useRef(refreshContacts);
  useEffect(() => { refreshContactsRef.current = refreshContacts; });
  useEffect(() => onMessagesArrived(() => { if (liveState() !== "live") void refreshContactsRef.current(); }), []);

  /** Shows a message as its conversation's latest, at the top of the list. */
  function showAsLatest(contactId: string, message: CommunicationMessage) {
    if (groupIdsRef.current.has(contactId)) {
      setGroups((current) => current.map((group) => (group.id === contactId && group.lastMessageAt !== message.createdAt
        ? { ...group, lastMessage: message.body.slice(0, 200), lastMessageAt: message.createdAt, lastMessageSenderId: message.senderId, lastMessageKind: message.attachment?.kind ?? null, lastMessageEvent: message.event, lastMessageDeleted: message.deleted }
        : group)));
      return;
    }
    setContacts((current) => {
      const contact = current.find((entry) => entry.id === contactId);
      if (!contact || contact.lastMessageAt === message.createdAt) return current;
      const updated = { ...contact, lastMessage: message.body.slice(0, 200), lastMessageAt: message.createdAt, lastMessageMine: message.senderId === (ready ? state.currentUserId : null), lastMessageKind: message.attachment?.kind ?? null, lastMessageDeleted: message.deleted };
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
    if (record) return recordMessage(contactId, body, null, replyTo);
    deliver({ id: crypto.randomUUID(), contactId, body, createdAt: new Date().toISOString(), replyTo, failed: false });
  }

  /** With offline work on, a message is kept on the device until the server has it; its bubble comes from there (`waiting`). */
  function recordMessage(contactId: string, body: string, file: Blob | null, replyTo: QuotedMessage | null, onStored?: () => void) {
    const chat = chatOf(contactId);
    void record!([{ kind: "chat.send", payload: { [chat.kind === "group" ? "groupId" : "contactId"]: chat.id, body, replyTo: replyTo?.id ?? null }, files: file ? [{ field: "attachment", blob: file }] : [], label: body.slice(0, 60) || null, view: { replyTo } }], { onStored, ...(body ? { draft: `chat.send:${chat.id}` } : {}) }).then((sent) => {
      if (sent.ok) return;
      if (file) return setSendError(sent.error === "forbidden" || sent.error === "invalid" || sent.error === "tooLarge" || sent.error === "messagesClosed" ? sent.error : "failed");
      setOutgoing((current) => [...current, { id: crypto.randomUUID(), contactId, body, createdAt: new Date().toISOString(), replyTo, failed: true }]);
    });
  }
  // What was sent from the device is a message like any other now.
  const addToThreadRef = useRef(addToThread);
  useEffect(() => { addToThreadRef.current = addToThread; });
  useEffect(() => onApplied((ops) => {
    for (const op of ops) {
      const message = op.kind === "chat.send" ? op.result?.message as CommunicationMessage | undefined : undefined;
      const chat = op.payload.contactId ?? op.payload.groupId;
      if (message && typeof chat === "string") addToThreadRef.current(chat, { ...message, replyTo: (op.view?.replyTo as QuotedMessage | null | undefined) ?? message.replyTo });
    }
  }), []);

  /** A message that did not go: tried again, or removed. */
  function retry(message: OutgoingMessage) {
    if (offline?.state.ops.some((op) => op.id === message.id)) return void retryOp(message.id);
    if (!record) return deliver(message);
    discard(message);
    recordMessage(message.contactId, message.body, null, message.replyTo);
  }
  function discard(message: OutgoingMessage) {
    if (offline?.state.ops.some((op) => op.id === message.id)) return void discardOperation(message.id);
    setOutgoing((current) => current.filter((entry) => entry.id !== message.id));
  }

  function deliver(message: OutgoingMessage) {
    setOutgoing((current) => [...current.filter((entry) => entry.id !== message.id), { ...message, failed: false }]);
    sendQueue.current = sendQueue.current.then(async () => {
      const result = await sendTextTo(chatOf(message.contactId), message.body, message.replyTo?.id ?? null);
      if (!result.ok) {
        setOutgoing((current) => current.map((entry) => (entry.id === message.id ? { ...entry, failed: true } : entry)));
        if (result.error === "messagesClosed") setSendError(result.error);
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
    setThreadNames({});
    setMembersOpen(false);
    setReply(null);
    setSendError(null);
    clearAttachments();
  }

  // Phones show the list or one conversation, so the conversation is a step of its own: Android's Back and the
  // iPhone's back swipe return to the list instead of leaving Communications (2026-12-23). One opened by a link has
  // no step: Back returns to the page that linked to it.
  const threadStepRef = useRef(false);
  useEffect(() => {
    const onBack = () => {
      if (!threadStepRef.current) return;
      threadStepRef.current = false;
      closeContact();
    };
    window.addEventListener("popstate", onBack);
    return () => window.removeEventListener("popstate", onBack);
  });

  /** The arrow in the conversation header, and a group that is gone: the same way back as the phone's own. */
  function leaveThread() {
    if (threadStepRef.current) window.history.back();
    else closeContact();
  }

  function learnNames(names: Readonly<Record<string, string>>) {
    setSenderNames((current) => ({ ...current, ...names }));
  }

  /** `member`: just joined, so read it whatever the list still says. */
  function openContact(contactId: string, member = false) {
    if (contactId === selectedId && thread?.status !== "error" && !member) return;
    if (!selectedId && contactId !== initialContactId && window.matchMedia("(max-width: 760px)").matches) {
      window.history.pushState(null, "", window.location.href);
      threadStepRef.current = true;
    }
    const request = ++requestRef.current;
    if (selectedId && selectedId !== contactId) draftsRef.current.set(selectedId, draft);
    setSelectedId(contactId);
    setReply(null);
    setContacts((current) => current.map((contact) => (contact.id === contactId && contact.unreadCount > 0 ? { ...contact, unreadCount: 0 } : contact)));
    setGroups((current) => current.map((group) => (group.id === contactId && group.unreadCount > 0 ? { ...group, unreadCount: 0 } : group)));
    setSendError(null);
    if (selectedId !== contactId) {
      setDraft(draftsRef.current.get(contactId) ?? "");
      setThreadNames({});
    }
    clearAttachments();
    // An Admin not in the group: nothing to read until it joins.
    const group = allGroups.find((entry) => entry.id === contactId);
    if (group && !group.isMember && !member) {
      setThread(null);
      return;
    }
    setThread({ status: "loading" });
    /** Without a connection: the conversation as this device last read it. */
    const failed = async () => {
      const kept = offline ? await threadHere(offline.userId, contactId).catch(() => null) : null;
      if (request !== requestRef.current) return;
      setThread(kept ? { status: "ready", messages: [...kept.messages] } : { status: "error" });
      if (kept) setThreadNames(kept.names);
    };
    if (!online) return void failed();
    void loadThread(chatOf(contactId)).then(
      (result) => {
        if (request !== requestRef.current) return;
        loadedAtRef.current = Date.now();
        if (!result.ok) return void failed();
        setThread({ status: "ready", messages: result.messages });
        if (offline) void keepThread(offline.userId, contactId, result.messages, result.names).catch(() => {});
        if (result.ok && result.names) { setThreadNames(result.names); learnNames(result.names); }
        // Opening the conversation read its messages (on the server): the badges update now, not at the next pulse.
        if (result.ok) lastSeenRef.current = result.messages[result.messages.length - 1]?.createdAt ?? null;
        if (result.ok && liveState() !== "live" && result.messages.some((message) => message.senderId !== currentUserId)) void pulseNow(["message"]);
      },
      () => void failed(),
    );
  }

  function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !canWrite || !threadOpen || sending || recorder.state === "recording") return;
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
    if (record) {
      setSendError(null);
      return recordMessage(contactId, body, file, reply, () => {
        if (contactId !== selectedIdRef.current) return;
        if (!voice) setDraft("");
        setReply(null);
        clearAttachments();
      });
    }
    startSending(async () => {
      const result = await sendAttachment(chatOf(contactId), body, file, reply?.id ?? null);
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
    const change = resign || !last ? null : await loadThreadSince(chatOf(contactId), last.createdAt);
    if (stale() || (change && !change.ok)) return;
    let apply: (current: CommunicationMessage[]) => CommunicationMessage[];
    let latest: CommunicationMessage | undefined;
    if (change?.ok && change.update) {
      const { contactReadAt } = change.update;
      // A text still being sent is shown already; its own answer replaces it.
      const arrived = change.update.messages.filter((message) => message.senderId !== currentUserId || !outgoingRef.current.some((sent) => sent.contactId === contactId && sent.body === message.body));
      apply = (current) => hideDeletedQuotes(markReadUpTo(addMessages(current, arrived), currentUserId, contactReadAt));
      const names = change.update.names;
      if (names && Object.keys(names).length > 0) { setThreadNames((current) => ({ ...current, ...names })); learnNames(names); }
      // Only a new message moves the conversation up the list (not an edit of an older one).
      latest = arrived.filter((message) => Date.parse(message.createdAt) > Date.parse(last.createdAt)).at(-1);
    } else {
      const whole = await loadThread(chatOf(contactId));
      if (stale() || !whole.ok) return;
      if (resign) loadedAtRef.current = startedAt;
      if (whole.names) setThreadNames(whole.names);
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
    if (signals === null || signals.some((signal) => !signal.chat || signal.chat.event !== "new")) return refreshThread();
    const news = signals.filter((signal) => signal.chat?.event === "new");
    // A message of this tab is shown by its own answer; it is not asked for again.
    if (news.some((signal) => signal.chat?.by === currentUserId?.toLowerCase())) await sendQueue.current;
    if (news.some((signal) => !signal.chat?.message || !knownMessages.current.has(signal.chat.message))) await refreshThread();
  }, {
    enabled: ready && threadReady,
    // New, edited or deleted messages here; in a group also someone else reading (the ticks need every member).
    match: (signal) => !signal.chat || (signal.chat.contact === selectedId?.toLowerCase()
      && (signal.chat.event === "new" || signal.chat.event === "changed" || (signal.chat.group && signal.chat.event === "read" && signal.chat.by !== currentUserId?.toLowerCase()))),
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
      if (chat.event === "changed") {
        // An edit or delete: the list's preview may be that message.
        news.add(chat.contact);
      } else if (chat.event === "read" && chat.by === currentUserId?.toLowerCase()) {
        // Read on another device or tab.
        setContacts((current) => (current.some((contact) => contact.id === chat.contact && contact.unreadCount > 0)
          ? current.map((contact) => (contact.id === chat.contact ? { ...contact, unreadCount: 0 } : contact)) : current));
        setGroups((current) => (current.some((group) => group.id === chat.contact && group.unreadCount > 0)
          ? current.map((group) => (group.id === chat.contact ? { ...group, unreadCount: 0 } : group)) : current));
      } else if (chat.event === "read" && chat.group) {
        // Another member read: the open group's ticks follow from its own handler.
      } else if (chat.event === "read" && chat.contact === selectedIdRef.current && currentUserId) {
        setThread((current) => {
          if (current?.status !== "ready") return current;
          const next = markReadUpTo(current.messages, currentUserId, chat.at);
          return next === current.messages ? current : { status: "ready", messages: next };
        });
      } else if (chat.event === "new" && chat.contact !== selectedIdRef.current) news.add(chat.contact);
    }
    if (signals.some((signal) => signal.chat?.event === "new" && signal.chat.by === currentUserId?.toLowerCase())) await sendQueue.current;
    for (const { chat } of signals) if (chat?.event === "new" && chat.message && knownMessages.current.has(chat.message)) news.delete(chat.contact);
    if (news.size > 3) return refreshContacts();
    // Groups are read again together, once.
    const people = [...news].filter((id) => !groupIdsRef.current.has(id));
    await Promise.all([...people.map(refreshContact), people.length < news.size ? refreshGroups() : undefined]);
  }, { enabled: ready, minGapMs: 0 });

  // The connection is back: the conversation as it is now.
  const wasOnline = useRef(online);
  useEffect(() => {
    if (online && !wasOnline.current && selectedIdRef.current) {
      if (threadRef.current?.status === "ready") void refreshThreadRef.current?.();
      else openContact(selectedIdRef.current);
    }
    wasOnline.current = online;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the connection changes
  }, [online]);

  // Open the requested conversation once, when that person is in the eligible list.
  const openedInitial = useRef(false);
  useEffect(() => {
    if (openedInitial.current || !initialContactId || !(contacts.some((contact) => contact.id === initialContactId) || groups.some((group) => group.id === initialContactId))) return;
    openedInitial.current = true;
    openContact(initialContactId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once for the initial contact
  }, [initialContactId, contacts, groups]);

  const features = ready && state.threadFeatures;
  const waiting: OutgoingMessage[] = [
    ...(offline?.state.ops ?? []).filter((op) => op.kind === "chat.send" && isUnsent(op) && (op.payload.contactId ?? op.payload.groupId) === selectedId).map((op) => ({
      id: op.id, contactId: selectedId!, createdAt: new Date(op.capturedAt).toISOString(), replyTo: (op.view?.replyTo as QuotedMessage | null | undefined) ?? null, failed: needsPerson(op),
      body: String(op.payload.body ?? "") || summaryOf({ body: "", kind: op.files[0]?.type.startsWith("image/") ? "image" : "voice" }, copy),
    })),
    ...outgoing.filter((message) => message.contactId === selectedId),
  ];
  const groupReadOnly = selectedGroup !== null && (selectedGroup.closed || !selectedGroup.isMember);
  const canWrite = selected !== null && threadOpen && !groupReadOnly;

  async function join() {
    if (!selectedGroup) return;
    const result = await joinChatGroup(selectedGroup.id).catch(() => null);
    if (!result?.ok) return showToast(copy.groupChat.failed);
    showToast(copy.groupChat.joined);
    const next = await loadGroups();
    if (next) setGroups(next);
    // Now a member: its messages from now on.
    groupIdsRef.current.add(selectedGroup.id);
    openContact(selectedGroup.id, true);
  }

  async function togglePin() {
    if (!selected) return;
    const chatId = selected.id;
    const next = !pins.has(chatId);
    const result = await nowOrLater({ action: "chat.pin", args: [chatId, next], entityId: chatId }, () => setChatPinned(chatId, next)).catch(() => null);
    if (!result?.ok) return showToast(copy.groupChat.failed);
    setPins((current) => {
      const updated = new Map(current);
      if (next) updated.set(chatId, new Date().toISOString()); else updated.delete(chatId);
      return updated;
    });
    if (!isLater(result)) showToast(next ? copy.groupChat.pinnedDone : copy.groupChat.unpinnedDone);
  }

  async function toggleArchive() {
    if (!selected) return;
    const next = !selected.archived;
    const result = await nowOrLater({ action: "chat.archive", args: [selected.id, next], entityId: selected.id }, () => setChatArchived(selected.id, next)).catch(() => null);
    if (!result?.ok) return showToast(copy.groupChat.failed);
    setContacts((current) => current.map((contact) => (contact.id === selected.id ? { ...contact, archived: next } : contact)));
    setGroups((current) => current.map((group) => (group.id === selected.id ? { ...group, archived: next } : group)));
    if (!isLater(result)) showToast(next ? copy.groupChat.archivedDone : copy.groupChat.unarchivedDone);
  }

  async function removeMessage(message: CommunicationMessage) {
    const chatId = selectedIdRef.current;
    if (!chatId) return;
    if (!(await confirm({ title: copy.groupChat.deleteConfirmTitle, message: copy.groupChat.deleteConfirmMessage, confirmLabel: copy.groupChat.deleteMessage, cancelLabel: copy.cancelCamera }))) return;
    const result = await nowOrLater({ action: "chat.delete", args: [chatOf(chatId).kind === "group", message.id], entityId: message.id, label: message.body }, () => deleteChatMessage(chatOf(chatId).kind === "group", message.id)).catch(() => null);
    if (!result?.ok) return showToast(copy.groupChat.moderationFailed);
    updateMessage(chatId, message.id, (entry) => ({ ...entry, body: "", attachment: null, deleted: true, replyTo: entry.replyTo }));
  }

  /** Changes one shown message (after an Admin edit or delete), then reads what else changed. */
  function updateMessage(chatId: string, messageId: string, change: (message: CommunicationMessage) => CommunicationMessage) {
    setThread((current) => (current?.status === "ready" && chatId === selectedIdRef.current
      ? { status: "ready", messages: hideDeletedQuotes(current.messages.map((entry) => (entry.id === messageId ? change(entry) : entry))) }
      : current));
    void refreshContact(chatId);
  }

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
      <section className={`communications-layout chat-layout${selected ? " has-thread" : ""}${listCollapsed ? " is-list-collapsed" : ""}`} aria-label={copy.title}>
        <Card as="aside" kind="content" className="communications-list-panel" titleId="communications-list-title" title={copy.title} description={copy.listDescription} actions={<div className="communications-list-actions">
            <span className="status tone-brand communications-count" aria-label={copy.conversationCount.replace("{count}", String(conversationCount))}>{conversationCount}</span>
            {isAdmin ? <button type="button" className="communications-icon-button is-quiet" onClick={() => (offline && !online ? offline.needsConnection() : setNewGroupOpen(true))} aria-label={copy.groupChat.newGroup} title={copy.groupChat.newGroup}><NewGroupIcon /></button> : null}
            <button type="button" className="communications-icon-button is-quiet communications-list-toggle" onClick={toggleList} aria-expanded={!listCollapsed} aria-controls="communications-list-body" aria-label={listCollapsed ? copy.expandList : copy.collapseList} title={listCollapsed ? copy.expandList : copy.collapseList}><SidebarIcon /></button>
          </div>} aria-labelledby="communications-list-title"><div className="communications-search-wrap communications-list-tools">
            <label className="search-control communications-search">
              <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m16 16 4 4" /></svg>
              <span className="sr-only">{copy.searchLabel}</span>
              <input type="search" placeholder={copy.searchPlaceholder} value={query} onChange={(event) => { setQuery(event.target.value); if (event.target.value.trim()) needEveryone(); }} disabled={!ready} />
            </label>
            <label className="communications-role-filter">
              <span className="sr-only">{copy.roleFilter}</span>
              <select className="select" value={roleFilter} onChange={(event) => { setRoleFilter(event.target.value as CommunicationContact["role"] | "all"); if (event.target.value !== "all") needEveryone(); }} disabled={!ready}>
                <option value="all">{copy.allRoles}</option>
                {availableRoles.map((role) => <option key={role} value={role}>{messages.navigation.roles[role]}</option>)}
              </select>
            </label>
            {availableBranches.length > 0 ? (
              <label className="communications-role-filter">
                <span className="sr-only">{copy.branchFilter}</span>
                <select className="select" value={branchFilter} onChange={(event) => { setBranchFilter(event.target.value); if (event.target.value !== "all") needEveryone(); }} disabled={!ready}>
                  <option value="all">{copy.allBranches}</option>
                  {availableBranches.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                  {hasUnbranched ? <option value="none">{copy.noBranch}</option> : null}
                </select>
              </label>
            ) : null}
          </div>{state.kind === "loading" ? (
            <ListMessage role="status" busy title={copy.loading} />
          ) : state.kind === "error" ? (
            <ListMessage
              role={state.reason === "viewOnly" ? "status" : "alert"}
              title={state.reason === "viewOnly" ? messages.viewAs.communicationsTitle : state.reason === "forbidden" ? copy.forbidden : copy.loadErrorTitle}
              description={state.reason === "viewOnly" ? messages.viewAs.communicationsDescription : state.reason === "notConfigured" ? copy.notConfiguredDescription : state.reason === "unavailable" ? copy.loadErrorDescription : undefined}
              action={state.reason === "unavailable" ? <a className="btn secondary" href={retryHref ?? `/communications`}>{copy.retry}</a> : undefined}
            />
          ) : contacts.length === 0 && groups.length === 0 && !showArchived ? (
            <ListMessage title={copy.noConversationsTitle} description={copy.noConversationsDescription} />
          ) : (
            <ul className="communications-contacts" id="communications-list-body">
              {/* WhatsApp style: the Archived row heads the list; inside it, a row back. */}
              <li>
                <button type="button" className="communications-contact communications-archive-row" onClick={() => openArchive(!showArchived)} title={listCollapsed ? (showArchived ? copy.groupChat.backFromArchive : copy.groupChat.archivedSection) : undefined}>
                  <span className="communications-contact-avatar communications-archive-icon" aria-hidden="true">{showArchived ? <BackArrowIcon /> : <ArchiveIcon />}</span>
                  <span className="communications-contact-body">
                    <span className="communications-contact-line">
                      <strong>{showArchived ? copy.groupChat.backFromArchive : copy.groupChat.archivedSection}</strong>
                      {!showArchived && archivedUnread > 0 ? <span className="chat-unread" role="img" aria-label={copy.unreadCount.replace("{count}", String(archivedUnread))}>{archivedUnread}</span> : null}
                    </span>
                  </span>
                </button>
              </li>
              {visible.length === 0 ? (
                <li><ListMessage role="status" title={showArchived && !query ? copy.groupChat.archivedEmpty : morePeople ? (directoryRead === "failed" ? copy.loadErrorTitle : copy.loading) : copy.noSearchResults} /></li>
              ) : listPage.visible.map((entry) => {
                const chat = entryOf(entry);
                const name = entry.kind === "direct" ? displayName(entry.contact) : tx(entry.group.name);
                return (
                  <li key={chat.id}>
                    <button
                      type="button"
                      className="communications-contact"
                      aria-current={chat.id === selectedId ? "true" : undefined}
                      onClick={() => openContact(chat.id)}
                      title={listCollapsed ? name : undefined}
                    >
                      {entry.kind === "direct"
                        ? <Avatar className="communications-contact-avatar" url={entry.contact.avatarUrl} fallback={name.trim().charAt(0)} />
                        : <span className="communications-contact-avatar communications-group-avatar" aria-hidden="true"><GroupIcon /></span>}
                      {listCollapsed && chat.unreadCount > 0 ? <span className="communications-contact-dot" aria-hidden="true">{chat.unreadCount > 99 ? "99+" : chat.unreadCount}</span> : null}
                      <span className="communications-contact-body">
                        <span className="communications-contact-line">
                          <strong>{name}</strong>
                          {pins.has(chat.id) ? <span className="communications-pinned" role="img" aria-label={copy.groupChat.pinnedLabel} title={copy.groupChat.pinnedLabel}><ChatPinIcon /></span> : null}
                          {chat.lastMessageAt ? <time dateTime={chat.lastMessageAt} suppressHydrationWarning>{listTime(Date.parse(chat.lastMessageAt))}</time> : null}
                        </span>
                        <span className="communications-contact-role">
                          {entry.kind === "direct" ? roleWithBranch(entry.contact) : [copy.groupChat.groupLabel, tx(entry.group.branchName), entry.group.closed ? copy.groupChat.closedLabel : null].filter(Boolean).join(" · ")}
                        </span>
                        <span className="communications-contact-line">
                          <span className="communications-contact-preview">
                            {entry.kind === "group" ? groupPreview(entry.group)
                              : entry.contact.lastMessageAt !== null ? `${entry.contact.lastMessageMine ? copy.youPrefix : ""}${preview(entry.contact)}` : copy.startConversation}
                          </span>
                          {chat.unreadCount > 0 ? <span className="chat-unread" role="img" aria-label={copy.unreadCount.replace("{count}", String(chat.unreadCount))}>{chat.unreadCount > 99 ? "99+" : chat.unreadCount}</span> : null}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
              {listPage.hasMore || morePeople ? (
                <li className="communications-load-more">
                  {directoryRead === "failed"
                    ? <LoadMoreButton messages={messages} onClick={() => { listPage.more(); needEveryone(); }} failed controls="communications-list-body" />
                    : <LoadOnScroll key={listPage.visible.length} label={messages.loadMore.loading} paused={directoryRead === "pending"} onReach={() => { listPage.more(); needEveryone(); }} />}
                </li>
              ) : null}
            </ul>
          )}</Card>

        <Card kind="content" className="communications-thread-panel" headClassName="communications-thread-head" lead={selected ? (
            <>
              <button type="button" className="communications-icon-button is-quiet chat-back" onClick={leaveThread} aria-label={copy.backToList} title={copy.backToList}><BackArrowIcon /></button>
              {selectedGroup
                ? <span className="communications-contact-avatar communications-group-avatar" aria-hidden="true"><GroupIcon /></span>
                : <Avatar className="communications-contact-avatar" url={selected.avatarUrl} fallback={selected.name.trim().charAt(0)} />}
            </>
          ) : undefined} actions={selected ? (
            <div className="communications-list-actions">
              {selectedGroup && selectedGroup.isMember ? <button type="button" className="communications-icon-button is-quiet" onClick={() => setMembersOpen(true)} aria-label={copy.groupChat.membersTitle} title={copy.groupChat.membersTitle}><GroupIcon /></button> : null}
              {/* The reader's own pin and archive: an existing conversation (or a group they are in). */}
              {(selectedGroup ? selectedGroup.isMember && !selectedGroup.closed : selectedContact?.lastMessageAt) ? (
                <button type="button" className="communications-icon-button is-quiet" onClick={() => void togglePin()} aria-pressed={pins.has(selected.id)} aria-label={pins.has(selected.id) ? copy.groupChat.unpin : copy.groupChat.pin} title={pins.has(selected.id) ? copy.groupChat.unpin : copy.groupChat.pin}><ChatPinIcon /></button>
              ) : null}
              {(selectedGroup ? selectedGroup.isMember && !selectedGroup.closed : selectedContact?.lastMessageAt) ? (
                <button type="button" className="communications-icon-button is-quiet" onClick={() => void toggleArchive()} aria-pressed={selected.archived} aria-label={selected.archived ? copy.groupChat.unarchive : copy.groupChat.archive} title={selected.archived ? copy.groupChat.unarchive : copy.groupChat.archive}><ArchiveIcon /></button>
              ) : null}
            </div>
          ) : undefined} titleId="communications-thread-title" title={selected ? selected.name : copy.threadTitle} description={selected ? selected.description : copy.threadDescription} aria-labelledby="communications-thread-title">{selected && ready && threadOpen && thread && (thread.status === "ready" ? thread.messages.length : 0) + waiting.length > 0 ? (
            <MessageList
              key={selected.id}
              messages={messages}
              locale={locale}
              currentUserId={state.currentUserId}
              contactName={selected.name}
              names={selectedGroup ? threadNames : undefined}
              readOnly={groupReadOnly}
              onEdit={isAdmin && !groupReadOnly ? setEditing : undefined}
              onDelete={isAdmin && !groupReadOnly ? (message) => void removeMessage(message) : undefined}
              thread={thread.status === "ready" ? thread.messages : NO_MESSAGES}
              outgoing={waiting}
              now={now}
              features={features}
              onReply={startReply}
              onForward={(message) => { setForwarding(message); needEveryone(); }}
              onCopy={copyText}
              onRetry={retry}
              onDiscard={discard}
            />
          ) : (
            <div className="communications-thread-empty" role={thread?.status === "error" && online ? "alert" : "status"} aria-busy={thread?.status === "loading" || undefined}>
              <span className="communications-empty-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24"><path d="M20 11.5a7.5 7.5 0 0 1-8 7.5 8.8 8.8 0 0 1-3.5-.7L4 20l1.2-3.5A7.2 7.2 0 0 1 4 12a7.5 7.5 0 0 1 8-7.5 7.5 7.5 0 0 1 8 7Z" /><path d="M8 12h.01M12 12h.01M16 12h.01" /></svg>
              </span>
              {!selected ? (
                <><strong>{copy.noThreadTitle}</strong><p>{copy.noThreadDescription}</p></>
              ) : mustJoin ? (
                <>
                  <strong>{selected.name}</strong>
                  <p>{isAdmin ? copy.groupChat.joinHint : copy.groupChat.notAdmin}</p>
                  {isAdmin && !selectedGroup?.closed ? <button className="btn primary" type="button" onClick={() => void join()}><GroupIcon />{copy.groupChat.join}</button> : null}
                </>
              ) : thread?.status === "loading" ? (
                <strong>{copy.threadLoading}</strong>
              ) : thread?.status === "error" ? (
                offline && !online ? (
                  <><strong>{offline.copy.live.unreadTitle}</strong><p>{offline.copy.live.unreadChat}</p></>
                ) : (
                  <>
                    <strong>{copy.threadLoadError}</strong>
                    <button className="btn secondary" type="button" onClick={() => openContact(selected.id)}>{copy.retry}</button>
                  </>
                )
              ) : (
                <><strong>{copy.noMessagesTitle}</strong><p>{copy.noMessagesDescription}</p></>
              )}
            </div>
          )}{/* The composer exists only for an open conversation one may write in. */}{selectedGroup?.closed ? (
            <p className="communications-send-error communications-closed-notice" role="status">{copy.groupChat.closedNotice}</p>
          ) : selected && state.kind === "ready" && state.messagesClosed ? (
            <p className="communications-send-error communications-closed-notice" role="status">{copy.messagesClosed}</p>
          ) : selected && !mustJoin ? (
            <>
              {sendError ? (
                <p className="communications-send-error" role="alert">
                  {sendError === "invalid" ? (image || voice ? copy.attachmentInvalid : copy.invalidMessage) : sendError === "tooLarge" ? copy.attachmentTooLarge : sendError === "forbidden" ? copy.forbidden : sendError === "messagesClosed" ? copy.messagesClosed : formError(copy.sendFailed)}
                </p>
              ) : null}
              {image ? (
                <div className="communications-attachment-preview">
                  <PhotoPreview messages={messages} photos={[{ src: image.url, alt: copy.imageLabel }]} index={0} />
                  <span>{image.file.name}</span>
                  <button type="button" className="communications-icon-button is-quiet" onClick={() => setImage(null)} disabled={sending} aria-label={copy.removeImage} title={copy.removeImage}><TrashIcon /></button>
                </div>
              ) : null}
              {reply ? (
                <div className="chat-reply-bar">
                  <div className="chat-quote"><QuoteText quoted={reply} name={reply.senderId === currentUserId ? copy.you : selectedGroup ? threadNames[reply.senderId] ?? copy.groupChat.formerMember : selected.name} copy={copy} /></div>
                  <button type="button" className="communications-icon-button is-quiet" onClick={() => setReply(null)} aria-label={copy.cancelReply} title={copy.cancelReply}><CloseIcon /></button>
                </div>
              ) : null}
              {photoNotice ? <p className="communications-send-error" role="status">{photoNotice}</p> : null}
              {recorder.problem ? (
                <VoiceProblem messages={messages} problem={recorder.problem} unsupported={copy.voiceUnsupported} className="communications-send-error" />
              ) : null}
              <form className="communications-composer" role="group" aria-label={copy.composerLabel} onSubmit={send}>
                <FormDraft name={`chat.send:${selected.id}`} state={{ text: draft }} restore={(kept) => setDraft((current) => current || kept.text)} />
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
                messages={messages}
                onChooseFile={chooseFromDevice}
                captureLabel={copy.capture}
                cancelLabel={copy.cancelCamera}
                onCapture={(photo) => void pickImage(photo)}
                onClose={() => setCameraOpen(false)}
                onProblem={onCameraProblem}
              />
              <LocationDialog
                open={locationOpen}
                locale={locale}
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
        fromGroup={selectedGroup !== null}
        contacts={contacts}
        loading={directoryRead === "pending"}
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
      {ready && isAdmin ? (
        <CreateGroupDialog open={newGroupOpen} messages={messages} onClose={() => setNewGroupOpen(false)}
          onCreated={(groupId) => {
            setNewGroupOpen(false);
            showToast(copy.groupChat.created);
            void loadGroups().then((next) => {
              if (!next) return;
              setGroups(next);
              groupIdsRef.current = new Set([...next.map((group) => group.id), ...(closedGroups ?? []).map((group) => group.id)]);
              setShowArchived(false);
              openContact(groupId);
            });
          }} />
      ) : null}
      {ready ? (
        <MembersDialog group={membersOpen ? selectedGroup : null} messages={messages} currentUserId={state.currentUserId} isAdmin={isAdmin}
          onClose={() => setMembersOpen(false)} notify={showToast}
          onChanged={() => { void refreshGroups(); void refreshThreadRef.current?.(); if (showArchived) void refreshClosedGroups(); }}
          onGone={() => { setMembersOpen(false); leaveThread(); void refreshGroups(); }} />
      ) : null}
      <EditMessageDialog message={editing} group={selectedGroup !== null} messages={messages} onClose={() => setEditing(null)}
        onSaved={(message, body) => {
          setEditing(null);
          showToast(copy.groupChat.edited);
          if (selectedId) updateMessage(selectedId, message.id, (entry) => ({ ...entry, body, edited: true }));
        }} />
      {confirmNode}
      {toast}
    </>
  );
}

/** The end of the list: scrolling to it shows a spinner and asks for the next batch (user request 2026-12-23). Keyed by the rows shown, so each batch asks once. */
function LoadOnScroll({ label, paused, onReach }: Readonly<{ label: string; paused: boolean; onReach: () => void }>) {
  const end = useRef<HTMLDivElement>(null);
  const reachRef = useRef(onReach);
  useEffect(() => { reachRef.current = onReach; });
  useEffect(() => {
    if (paused || !end.current) return;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      reachRef.current();
    });
    observer.observe(end.current);
    return () => observer.disconnect();
  }, [paused]);
  return <div className="load-more" ref={end} role="status"><span className="load-more-spinner" aria-hidden="true" /><small className="load-more-count">{label}</small></div>;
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
