"use client";

import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { EditIcon, TrashIcon, WarningIcon } from "@/components/fleet/modal-icons";
import type { AttachmentKind, CommunicationMessage, GroupEvent, QuotedMessage } from "@/features/communications/model";
import { TranslatedMessage, useContentText } from "@/components/i18n/content-text";
import { messageSummary, readSharedLocation, splitLinks } from "@/features/communications/text";
import { FEED_TIME_ZONE, feedPeriod } from "@/features/notifications/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { ChevronDownIcon, CopyIcon, ForwardIcon, PendingClock, PhotoIcon, ReadTicks, ReplyIcon, SentTick, VoiceIcon } from "./chat-icons";
import { LocationCard } from "./location-card";

/** A text message on its way to the server, or one that did not get there. */
export type OutgoingMessage = Readonly<{
  id: string;
  contactId: string;
  body: string;
  createdAt: string;
  replyTo: QuotedMessage | null;
  failed: boolean;
}>;

type Props = Readonly<{
  messages: Messages;
  locale: Locale;
  currentUserId: string;
  contactName: string;
  thread: readonly CommunicationMessage[];
  outgoing: readonly OutgoingMessage[];
  now: number;
  /** Replies, forwarding, and read ticks are available. */
  features: boolean;
  onReply: (message: CommunicationMessage) => void;
  onForward: (message: CommunicationMessage) => void;
  onCopy: (text: string) => void;
  onRetry: (message: OutgoingMessage) => void;
  onDiscard: (message: OutgoingMessage) => void;
  /** Group chat: the people's names by id (senders, system lines); others' messages show who wrote them. */
  names?: Readonly<Record<string, string>>;
  /** No replies (a closed group). */
  readOnly?: boolean;
  /** Admin moderation: edit or delete any message (the database checks the same). */
  onEdit?: (message: CommunicationMessage) => void;
  onDelete?: (message: CommunicationMessage) => void;
}>;

const EVENT_TEXT: Record<GroupEvent, "eventCreated" | "eventJoined" | "eventAdded" | "eventRemoved" | "eventLeft" | "eventAutoRemoved" | "eventRenamed" | "eventArchived"> = {
  created: "eventCreated", joined: "eventJoined", added: "eventAdded", removed: "eventRemoved",
  left: "eventLeft", auto_removed: "eventAutoRemoved", renamed: "eventRenamed", archived: "eventArchived",
};

/** Within this distance of the end, new messages keep the end in view. */
const NEAR_END_PX = 80;
const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: FEED_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

/** "Today", "Yesterday", or the date, in the reader's language. */
export function dayLabel(at: number, now: number, locale: Locale, style: "long" | "short"): string {
  const period = feedPeriod(at, now);
  if (period !== "earlier") return new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(period === "today" ? 0 : -1, "day");
  return new Intl.DateTimeFormat(locale, { ...(style === "long" ? { day: "numeric", month: "long", year: "numeric" } : { dateStyle: "short" }), timeZone: FEED_TIME_ZONE }).format(at);
}

/** One line for a quoted or listed message: attachment kind, then text. */
export function summaryOf(message: Readonly<{ body: string; kind: AttachmentKind | null }>, copy: Messages["communicationsPage"]): string {
  const kind = message.kind === "image" ? copy.imageLabel : message.kind === "voice" ? copy.voiceLabel : null;
  return [kind, message.body ? messageSummary(message.body, copy.locationLabel) : null].filter(Boolean).join(" · ");
}

/** The open conversation: day separators, grouped bubbles, and a list that stays at its end unless the reader scrolled up. */
export function MessageList({ messages, locale, currentUserId, contactName, thread, outgoing, now, features, onReply, onForward, onCopy, onRetry, onDiscard, names, readOnly, onEdit, onDelete }: Props) {
  const copy = messages.communicationsPage;
  const boxRef = useRef<HTMLDivElement>(null);
  const streamRef = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  const [away, setAway] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const [menu, setMenu] = useState<{ id: string; up: boolean } | null>(null);
  const [highlighted, setHighlighted] = useState<string | null>(null);
  const time = useMemo(() => new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: FEED_TIME_ZONE }), [locale]);

  function toEnd() {
    const box = boxRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }

  function onScroll() {
    const box = boxRef.current;
    if (!box) return;
    atEnd.current = box.scrollHeight - box.scrollTop - box.clientHeight < NEAR_END_PX;
    setAway(!atEnd.current);
    if (atEnd.current) setUnseen(false);
  }

  const last = thread[thread.length - 1];
  const lastId = last?.id;
  const lastMine = last?.senderId === currentUserId;
  // Before paint: the reader's own message always comes into view, someone else's only when they were at the end.
  const shownLast = useRef(lastId);
  useLayoutEffect(() => {
    const arrived = shownLast.current !== lastId;
    shownLast.current = lastId;
    if (atEnd.current || (arrived && lastMine)) toEnd();
    else if (arrived) setUnseen(true);
  }, [lastId, lastMine]);
  useLayoutEffect(() => {
    if (outgoing.length > 0) toEnd();
  }, [outgoing.length]);

  // Pictures and maps that load, or the composer growing, do not push the end out of view.
  useEffect(() => {
    if (!boxRef.current || !streamRef.current) return;
    const observer = new ResizeObserver(() => { if (atEnd.current) toEnd(); });
    observer.observe(boxRef.current);
    observer.observe(streamRef.current);
    return () => observer.disconnect();
  }, []);

  const menuId = menu?.id;
  useEffect(() => {
    if (!menuId) return;
    const onPointer = (event: PointerEvent) => {
      if (!(event.target instanceof Element) || !event.target.closest(".chat-menu-wrap.is-open")) setMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMenu(null);
      document.getElementById(`chat-menu-${menuId}`)?.focus();
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuId]);

  useEffect(() => {
    if (!highlighted) return;
    const timer = window.setTimeout(() => setHighlighted(null), 1_600);
    return () => window.clearTimeout(timer);
  }, [highlighted]);

  function openMenu(id: string, button: HTMLElement) {
    const box = boxRef.current?.getBoundingClientRect();
    // Opens toward the side of the list with more room, so it is never cut off.
    const up = box ? button.getBoundingClientRect().top - box.top > box.height / 2 : false;
    setMenu((current) => (current?.id === id ? null : { id, up }));
  }

  function goTo(id: string) {
    const target = document.getElementById(`chat-message-${id}`);
    if (!target) return; // older than the messages loaded
    target.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
    setHighlighted(id);
  }

  const group = names !== undefined;
  const nameOf = (senderId: string) => (senderId === currentUserId ? copy.you : group ? names[senderId] ?? copy.groupChat.formerMember : contactName);
  const eventText = (message: CommunicationMessage) => copy.groupChat[EVENT_TEXT[message.event!]]
    .replace("{actor}", nameOf(message.senderId))
    .replace("{target}", message.eventTarget ? nameOf(message.eventTarget) : copy.groupChat.formerMember)
    .replace("{name}", message.body);
  const act = (action: () => void) => () => { setMenu(null); action(); };

  return (
    <div className="chat-area">
      <div ref={boxRef} className="chat-log" role="log" aria-live="polite" aria-labelledby="communications-thread-title" tabIndex={0} onScroll={onScroll}>
        <div ref={streamRef} className="chat-stream">
          {thread.map((message, index) => {
            const at = Date.parse(message.createdAt);
            const previous = thread[index - 1];
            const newDay = !previous || dayKey.format(Date.parse(previous.createdAt)) !== dayKey.format(at);
            const mine = message.senderId === currentUserId;
            const open = menu?.id === message.id;
            const dayLine = newDay ? <p className="chat-day" suppressHydrationWarning><span>{dayLabel(at, now, locale, "long")}</span></p> : null;
            // A group's system line (member added, left, …): centred like the day, no bubble.
            if (message.event) return <Fragment key={message.id}>{dayLine}<p className="chat-day chat-event" id={`chat-message-${message.id}`} dir="auto"><span>{eventText(message)}</span></p></Fragment>;
            const first = newDay || previous.senderId !== message.senderId || previous.event !== null;
            const moderate = !message.deleted && onEdit && onDelete;
            const actions = !message.deleted && (features || message.body || moderate);
            return (
              <Fragment key={message.id}>
                {dayLine}
                <div
                  id={`chat-message-${message.id}`}
                  className={["chat-bubble", mine ? "is-mine" : "", first ? "is-first" : "", highlighted === message.id ? "is-highlighted" : "", message.deleted ? "is-deleted" : ""].filter(Boolean).join(" ")}
                >
                  {group && !mine && first ? <span className="chat-sender" dir="auto">{nameOf(message.senderId)}</span> : null}
                  {message.deleted ? (
                    <Body body="" messages={messages}>
                      <span className="chat-deleted"><TrashIcon />{copy.groupChat.deletedMessage}</span>
                      <time dir="auto" dateTime={message.createdAt}>{time.format(at)}</time>
                    </Body>
                  ) : <>
                  {message.forwarded ? <span className="chat-forwarded"><ForwardIcon />{copy.forwardedLabel}</span> : null}
                  {message.replyTo ? <Quote quoted={message.replyTo} name={nameOf(message.replyTo.senderId)} copy={copy} onOpen={() => goTo(message.replyTo!.id)} /> : null}
                  {message.attachment ? <Attachment kind={message.attachment.kind} url={message.attachment.url} copy={copy} /> : null}
                  <Body body={message.body} messages={messages}>
                    {message.edited ? <span className="chat-edited">{copy.groupChat.editedLabel}</span> : null}
                    <time dir="auto" dateTime={message.createdAt}>{time.format(at)}</time>
                    {mine ? <Ticks read={message.read} copy={copy} /> : null}
                  </Body>
                  </>}
                  {actions ? (
                    <div className={`chat-menu-wrap${open ? " is-open" : ""}`}>
                      <button type="button" id={`chat-menu-${message.id}`} className="chat-menu-button" aria-haspopup="menu" aria-expanded={open} aria-label={copy.messageActions} title={copy.messageActions}
                        onClick={(event) => openMenu(message.id, event.currentTarget)}><ChevronDownIcon /></button>
                      {open ? (
                        <div className={`communications-photo-menu chat-menu${menu.up ? " is-up" : ""}`} role="menu" aria-label={copy.messageActions}>
                          {features && !readOnly ? <button type="button" role="menuitem" autoFocus onClick={act(() => onReply(message))}><ReplyIcon />{copy.reply}</button> : null}
                          {features ? <button type="button" role="menuitem" autoFocus={readOnly} onClick={act(() => onForward(message))}><ForwardIcon />{copy.forward}</button> : null}
                          {message.body ? <button type="button" role="menuitem" autoFocus={!features} onClick={act(() => onCopy(message.body))}><CopyIcon />{copy.copyText}</button> : null}
                          {moderate && message.body ? <button type="button" role="menuitem" autoFocus={!features && !message.body} onClick={act(() => onEdit(message))}><EditIcon />{copy.groupChat.editMessage}</button> : null}
                          {moderate ? <button type="button" role="menuitem" className="is-danger" autoFocus={!features && !message.body} onClick={act(() => onDelete(message))}><TrashIcon />{copy.groupChat.deleteMessage}</button> : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </Fragment>
            );
          })}
          {outgoing.map((message, index) => (
            <div key={message.id} className={`chat-bubble is-mine${index === 0 && !lastMine ? " is-first" : ""}${message.failed ? " is-failed" : ""}`}>
              {message.replyTo ? <Quote quoted={message.replyTo} name={nameOf(message.replyTo.senderId)} copy={copy} onOpen={() => goTo(message.replyTo!.id)} /> : null}
              <Body body={message.body} messages={messages}>
                <time dir="auto" dateTime={message.createdAt}>{time.format(Date.parse(message.createdAt))}</time>
                {message.failed ? null : <span className="chat-ticks" role="img" aria-label={copy.statusSending} title={copy.statusSending}><PendingClock /></span>}
              </Body>
              {message.failed ? (
                <span className="chat-failed" role="alert">
                  <WarningIcon />{copy.notSent}
                  <button type="button" onClick={() => onRetry(message)}>{copy.retry}</button>
                  <button type="button" onClick={() => onDiscard(message)}>{copy.discard}</button>
                </span>
              ) : null}
            </div>
          ))}
        </div>
      </div>
      {away ? (
        <button type="button" className={`chat-to-end${unseen ? " has-new" : ""}`} onClick={toEnd} aria-label={unseen ? copy.newMessages : copy.jumpToLatest} title={unseen ? copy.newMessages : copy.jumpToLatest}>
          {unseen ? <span>{copy.newMessages}</span> : null}<ChevronDownIcon />
        </button>
      ) : null}
    </div>
  );
}

/** Text with its line breaks and links, or a shared location; the time sits at the end of the last line. */
function Body({ body, messages, children }: Readonly<{ body: string; messages: Messages; children: React.ReactNode }>) {
  const shared = body ? readSharedLocation(body) : null;
  const text = shared ? shared.text : body;
  return (
    <>
      {shared ? <LocationCard location={shared.location} copy={messages.communicationsPage} attribution={messages.gpsTracking.mapAttribution} /> : null}
      <div className="chat-body" dir={text ? "auto" : undefined}>
        {text ? (
          <span className="chat-text">
            <TranslatedMessage text={text} label={messages.translation.messageLabel}>
              {splitLinks(text).map((part, index) => (part.href
                ? <a key={index} href={part.href} target="_blank" rel="noopener noreferrer" dir="ltr">{part.text}</a>
                : part.text))}
            </TranslatedMessage>
          </span>
        ) : null}
        <span className="chat-meta">{children}</span>
      </div>
    </>
  );
}

function Ticks({ read, copy }: Readonly<{ read: boolean; copy: Messages["communicationsPage"] }>) {
  const label = read ? copy.statusRead : copy.statusSent;
  return <span className={`chat-ticks${read ? " is-read" : ""}`} role="img" aria-label={label} title={label}>{read ? <ReadTicks /> : <SentTick />}</span>;
}

function Quote({ quoted, name, copy, onOpen }: Readonly<{ quoted: QuotedMessage; name: string; copy: Messages["communicationsPage"]; onOpen: () => void }>) {
  return <button type="button" className="chat-quote" onClick={onOpen}><QuoteText quoted={quoted} name={name} copy={copy} /></button>;
}

/** The quoted message's sender and first lines (above a reply, and above the composer while writing one). */
export function QuoteText({ quoted, name, copy }: Readonly<{ quoted: QuotedMessage; name: string; copy: Messages["communicationsPage"] }>) {
  const tx = useContentText();
  return (
    <>
      <strong>{name}</strong>
      <span className="chat-quote-text" dir="auto">
        {quoted.kind === "image" ? <PhotoIcon /> : quoted.kind === "voice" ? <VoiceIcon /> : null}
        {/* Nothing left of it: it was deleted. */}
        {summaryOf({ body: tx(quoted.body), kind: quoted.kind }, copy) || copy.groupChat.deletedMessage}
      </span>
    </>
  );
}

/** An image (opens full size in a new tab) or a voice recording; a notice when its link could not be made. */
function Attachment({ kind, url, copy }: Readonly<{ kind: AttachmentKind; url: string | null; copy: Messages["communicationsPage"] }>) {
  if (!url) return <span className="communications-attachment-missing">{copy.attachmentUnavailable}</span>;
  if (kind === "voice") return <audio className="communications-message-audio" controls preload="metadata" src={url} aria-label={copy.voiceLabel} />;
  return (
    <a className="communications-message-image" href={url} target="_blank" rel="noopener noreferrer" aria-label={copy.openImage}>
      {/* eslint-disable-next-line @next/next/no-img-element -- short-lived signed storage URL, not optimizable */}
      <img src={url} alt={copy.imageLabel} loading="lazy" />
    </a>
  );
}
