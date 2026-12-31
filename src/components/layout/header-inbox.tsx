"use client";

import Link from "next/link";
import { useRouter } from "@/components/offline/router";
import { createContext, useContext, useEffect, useId, useRef, useState, type ReactNode, type Ref } from "react";
import { describe, NotificationIcon, timeLabel } from "@/components/admin/general-notifications-feed";
import { feedItemHref, marksReadOnOpen, type FeedLinkSection } from "@/components/admin/feed-item-href";
import { fetchOperationalFeed, markNotificationRead, markNotificationsRead } from "@/features/notifications/actions";
import { readOnView, sortFeed, type Feed, type FeedItem, type FeedPulse } from "@/features/notifications/model";
import { useOffline } from "@/components/offline/offline-provider";
import { feedHere, keepFeed } from "@/features/offline/client/threads";
import { pulseNow } from "./notification-pulse";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useContentText } from "@/components/i18n/content-text";

/**
 * Header notification bell and chat icon (user request 2026-12-13): live unread
 * counts and a small pop-up of the latest notifications or conversations.
 *
 * The counts come from the app shell's notification pulse (the same poll as the
 * sidebar badges), shared through this context, so the header adds no polling.
 * A pop-up loads the reader's feed when it opens. Opening the bell's pop-up
 * reads the notifications it displays (user decision 2026-12-17), except
 * critical ones, which are read on the Notifications page or by opening them;
 * nothing here acknowledges a critical alarm. The chat pop-up reads nothing:
 * a conversation is read only when opened.
 */

const POPUP_ITEMS = 6;

/** What a pop-up displays: the newest notifications, or the newest conversations. */
function panelItems(feed: Feed, panel: Panel): FeedItem[] {
  return sortFeed(feed.items.filter((item) => (item.source === "message") === (panel === "messages"))).slice(0, POPUP_ITEMS);
}

export type HeaderInboxValue = Readonly<{
  locale: Locale;
  /** Null until the first pulse has loaded. */
  pulse: FeedPulse | null;
  linkSection: FeedLinkSection;
  /** The reader has a Communications page. */
  canChat: boolean;
}>;

const HeaderInboxContext = createContext<HeaderInboxValue | null>(null);

export function HeaderInboxProvider({ value, children }: Readonly<{ value: HeaderInboxValue | null; children: ReactNode }>) {
  return <HeaderInboxContext.Provider value={value}>{children}</HeaderInboxContext.Provider>;
}

/** The count on a bell that is only a link: the Developer's unread notifications about the system, as in the sidebar. */
export const HeaderBellCount = createContext(0);

type Panel = "notifications" | "messages";
type FeedState = Readonly<{ status: "loading" } | { status: "failed" } | { status: "ready"; feed: Feed }>;

const count = (value: number) => (value > 99 ? "99+" : String(value));

function BellIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" /><path d="M10 21h4" /></svg>;
}

function ChatIcon() {
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11.5a7.5 7.5 0 0 1-8 7.5 8.8 8.8 0 0 1-3.5-.7L4 20l1.2-3.5A7.2 7.2 0 0 1 4 12a7.5 7.5 0 0 1 8-7.5 7.5 7.5 0 0 1 8 7Z" /><path d="M8 12h.01M12 12h.01M16 12h.01" /></svg>;
}

/**
 * The bell (and the chat icon when the reader has Communications). `accountRequests`: pending account
 * requests, added to the bell for readers who review them. Without a feed (no pulse context) the bell is a
 * plain link to `fallbackHref`, or nothing.
 */
export function HeaderInbox({ messages, accountRequests = 0, fallbackHref }: Readonly<{
  messages: Messages;
  accountRequests?: number;
  fallbackHref?: string;
}>) {
  const context = useContext(HeaderInboxContext);
  const linkCount = useContext(HeaderBellCount);
  const controls = messages.headerControls;
  const [open, setOpen] = useState<Panel | null>(null);
  const [state, setState] = useState<FeedState>({ status: "loading" });
  const panelRef = useRef<HTMLDivElement>(null);
  const buttons = useRef<Partial<Record<Panel, HTMLButtonElement | null>>>({});
  const panelId = useId();
  const router = useRouter();

  const offline = useOffline();
  const reader = offline?.userId ?? null;
  const online = offline?.state.online ?? true;

  // Load the feed each time a pop-up opens; without a connection, as this device last read it.
  useEffect(() => {
    if (!open) return;
    let active = true;
    const show = (next: FeedState) => { if (active) setState(next); };
    const failed = async () => {
      const kept = reader ? await feedHere(reader).catch(() => null) : null;
      show(kept ? { status: "ready", feed: kept } : { status: "failed" });
    };
    if (!online) void failed();
    else void fetchOperationalFeed().then(
      (result) => {
        if (!result.ok) return void failed();
        show({ status: "ready", feed: result.data });
        if (reader) void keepFeed(reader, result.data).catch(() => {});
      },
      () => void failed(),
    );
    return () => { active = false; };
  }, [open, reader, online]);

  // The bell's pop-up displayed its notifications: mark them read (not critical ones), then refresh the badges.
  useEffect(() => {
    if (open !== "notifications" || state.status !== "ready" || !online) return;
    const ids = readOnView(panelItems(state.feed, "notifications"), { skipCritical: true });
    if (ids.length === 0) return;
    void markNotificationsRead(ids).then((result) => { if (result.ok && result.marked > 0) void pulseNow(); }, () => undefined);
  }, [open, state, online]);

  // Close on a click outside or Escape (focus back to the icon).
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      // Inside the pop-up or on an icon (the icon toggles it itself).
      if (panelRef.current?.contains(target) || Object.values(buttons.current).some((button) => button?.contains(target))) return;
      setOpen(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      buttons.current[open]?.focus();
      setOpen(null);
    };
    document.addEventListener("pointerdown", onPointer);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  if (!context) {
    if (!fallbackHref) return null;
    const waiting = accountRequests + linkCount;
    return (
      <Link className="intro-notification" href={fallbackHref} aria-label={waiting ? `${controls.notifications}, ${controls.unreadCount.replace("{count}", String(waiting))}` : controls.notifications} title={controls.notifications}>
        <BellIcon />
        {waiting ? <i aria-hidden="true">{count(waiting)}</i> : null}
      </Link>
    );
  }

  const unread = (context.pulse?.unread ?? 0) + accountRequests;
  const unreadMessages = context.pulse?.messages ?? 0;

  function toggle(panel: Panel) {
    setState({ status: "loading" });
    setOpen((current) => (current === panel ? null : panel));
  }

  function openItem(item: FeedItem) {
    // Opening an item reads it; it never acknowledges a critical alarm.
    if (online && !item.read && marksReadOnOpen(item)) void markNotificationRead(item.id).then(() => pulseNow(), () => undefined);
    setOpen(null);
    const href = feedItemHref(item, context!.linkSection);
    router.push(href ?? "/notifications");
  }

  const iconButton = (panel: Panel, label: string, value: number, icon: ReactNode) => (
    <button
      ref={(node) => { buttons.current[panel] = node; }}
      type="button"
      className={`intro-notification${open === panel ? " is-open" : ""}`}
      aria-label={value ? `${label}, ${controls.unreadCount.replace("{count}", String(value))}` : label}
      title={label}
      aria-haspopup="dialog"
      aria-expanded={open === panel}
      aria-controls={open === panel ? panelId : undefined}
      onClick={() => toggle(panel)}
    >
      {icon}
      {value ? <i aria-hidden="true">{count(value)}</i> : null}
    </button>
  );

  return (
    // No wrapper: the icons stay direct children of `.intro-icon-group`, which anchors the pop-up.
    <>
      {iconButton("notifications", controls.notifications, unread, <BellIcon />)}
      {context.canChat ? iconButton("messages", controls.messages, unreadMessages, <ChatIcon />) : null}
      {open ? (
        <InboxPanel
          ref={panelRef}
          id={panelId}
          panel={open}
          state={state}
          locale={context.locale}
          messages={messages}
          accountRequests={open === "notifications" ? accountRequests : 0}
          onOpen={openItem}
          onClose={() => setOpen(null)}
        />
      ) : null}
    </>
  );
}

function InboxPanel({ ref, id, panel, state, locale, messages, accountRequests, onOpen, onClose }: Readonly<{
  ref: Ref<HTMLDivElement>;
  id: string;
  panel: Panel;
  state: FeedState;
  locale: Locale;
  messages: Messages;
  accountRequests: number;
  onOpen: (item: FeedItem) => void;
  onClose: () => void;
}>) {
  const tx = useContentText();
  const controls = messages.headerControls;
  const copy = messages.notificationsCenter;
  const isMessages = panel === "messages";
  const title = isMessages ? controls.recentMessages : controls.recentNotifications;
  const items = state.status === "ready" ? panelItems(state.feed, panel) : [];
  const now = state.status === "ready" ? Date.parse(state.feed.generatedAt) : 0;

  return (
    <div ref={ref} className="header-inbox-panel" id={id} role="dialog" aria-label={title}>
      <header>
        <strong>{title}</strong>
      </header>
      <div className="header-inbox-body" aria-live="polite" aria-busy={state.status === "loading" || undefined}>
        {accountRequests > 0 ? (
          <Link className="header-inbox-item unread" href="/notifications?tab=accounts" onClick={onClose}>
            <span className="icon-tile tone-info" aria-hidden="true"><svg viewBox="0 0 24 24"><NotificationIcon category="approvals" /></svg></span>
            <span className="notification-copy"><strong>{controls.accountRequests.replace("{count}", new Intl.NumberFormat(locale).format(accountRequests))}</strong></span>
          </Link>
        ) : null}
        {state.status === "loading" ? <p className="header-inbox-state">{controls.inboxLoading}</p> : null}
        {state.status === "failed" ? <p className="header-inbox-state" role="alert">{controls.inboxError}</p> : null}
        {state.status === "ready" && items.length === 0 && accountRequests === 0 ? (
          <p className="header-inbox-state">{isMessages ? controls.noMessages : copy.emptyTitle}</p>
        ) : null}
        {items.map((item) => {
          const { title: itemTitle, description } = describe(item, messages, locale, tx);
          const urgent = item.priority === "urgent";
          const time = timeLabel(Date.parse(item.occurredAt), now, locale);
          return (
            <button
              key={item.id}
              type="button"
              className={`header-inbox-item ${item.read ? "read" : "unread"}${urgent ? " urgent" : ""}`}
              onClick={() => onOpen(item)}
              aria-label={`${itemTitle}. ${description}. ${time}. ${copy.stateLabels[item.read ? "read" : "unread"]}${urgent ? ` — ${copy.urgentLabel}` : ""}`}
            >
              <span className={`icon-tile ${urgent ? "tone-danger" : "tone-info"}`} aria-hidden="true">
                <svg viewBox="0 0 24 24"><NotificationIcon category={item.category} /></svg>
              </span>
              <span className="notification-copy">
                <strong>{itemTitle}</strong>
                <small>{description}</small>
              </span>
              <time dateTime={item.occurredAt}>{time}</time>
            </button>
          );
        })}
      </div>
      <footer>
        <Link href={isMessages ? "/communications" : "/notifications"} onClick={onClose}>
          {isMessages ? controls.openCommunications : controls.viewAllNotifications}
        </Link>
      </footer>
    </div>
  );
}
