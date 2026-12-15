"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FocusEvent } from "react";
import { describe, NotificationIcon } from "@/components/admin/general-notifications-feed";
import { feedItemHref, marksReadOnOpen, type FeedLinkSection } from "@/components/admin/feed-item-href";
import { fetchOperationalFeed, markNotificationRead } from "@/features/notifications/actions";
import { pulseItemId, sortFeed, type FeedItem, type PulseArrival } from "@/features/notifications/model";
import { pulseNow } from "./notification-pulse";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

/**
 * Pop-ups for new notifications (user request 2026-12-14), fed by the app
 * shell's notification pulse:
 *   - a regular notification: the dark design-system toast at the bottom
 *     corner, for `NORMAL_MS`;
 *   - an urgent one (`priority: "urgent"`): the red alert banner at the top
 *     centre, for the longer `URGENT_MS`.
 * Hovering or focusing a pop-up pauses its timer. Each can be opened (same
 * destination and read marking as the header pop-up) or dismissed; the item
 * stays in the notifications feed either way. At most `VISIBLE` of each kind
 * are shown; the rest are summed up in one "more" pop-up that opens the feed.
 */

const NORMAL_MS = 6_000;
const URGENT_MS = 20_000;
const VISIBLE = 3;
const LEAVE_MS = 320;

type Popup = Readonly<{
  key: string;
  urgent: boolean;
  /** Null: a summary of `count` notifications, opening the feed. */
  item: FeedItem | null;
  count: number;
  /** A summary after other pop-ups ("{count} more"), not in place of them. */
  more?: boolean;
  leaving?: boolean;
}>;

let sequence = 0;

/** The pop-ups of one kind for an arrival: up to `VISIBLE`, the last replaced by a summary when there are more. */
function popupsFor(items: readonly FeedItem[], missing: number, urgent: boolean): Popup[] {
  const total = items.length + missing;
  if (total === 0) return [];
  const shown = total > VISIBLE ? items.slice(0, VISIBLE - 1) : items;
  const popups: Popup[] = shown.map((item) => ({ key: `${item.id}:${sequence += 1}`, urgent, item, count: 1 }));
  const rest = total - shown.length;
  if (rest > 0) popups.push({ key: `more:${sequence += 1}`, urgent, item: null, count: rest, more: shown.length > 0 });
  return popups;
}

export function NotificationPopups({ arrival, locale, messages, linkSection }: Readonly<{
  /** The latest pulse arrival; a new array each time. */
  arrival: readonly PulseArrival[] | null;
  locale: Locale;
  messages: Messages;
  linkSection: FeedLinkSection;
}>) {
  const [popups, setPopups] = useState<Popup[]>([]);
  const router = useRouter();

  // Load the arrived items' details, then show them (newest first, older pop-ups of the same kind make room).
  useEffect(() => {
    if (!arrival || arrival.length === 0) return;
    let active = true;
    const add = (found: readonly FeedItem[]) => {
      const urgentIds = new Set(arrival.filter((entry) => entry.urgent).map((entry) => entry.id));
      const isUrgent = (item: FeedItem) => urgentIds.has(pulseItemId(item));
      const urgentItems = found.filter(isUrgent);
      const normalItems = found.filter((item) => !isUrgent(item));
      // Items read or gone since the pulse are left out; if the feed could not load, a summary stands in for them.
      const added = [
        ...popupsFor(urgentItems, found.length === 0 ? urgentIds.size : 0, true),
        ...popupsFor(normalItems, found.length === 0 ? arrival.length - urgentIds.size : 0, false),
      ];
      if (added.length === 0) return;
      setPopups((current) => {
        const next = [...added, ...current.filter((popup) => !popup.leaving)];
        return [...next.filter((popup) => popup.urgent).slice(0, VISIBLE), ...next.filter((popup) => !popup.urgent).slice(0, VISIBLE)];
      });
    };
    void fetchOperationalFeed().then(
      (result) => {
        if (!active) return;
        if (!result.ok) return add([]);
        const wanted = new Set(arrival.map((entry) => entry.id));
        const found = sortFeed(result.data.items).filter((item) => !item.read && wanted.has(pulseItemId(item)));
        // Everything was read in the meantime: nothing to show.
        if (found.length > 0) add(found);
      },
      () => { if (active) add([]); },
    );
    return () => { active = false; };
  }, [arrival]);

  const leaveTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = leaveTimers.current;
    return () => { for (const timer of timers) clearTimeout(timer); };
  }, []);

  const dismiss = useCallback((key: string) => {
    setPopups((current) => current.map((popup) => (popup.key === key ? { ...popup, leaving: true } : popup)));
    const timer = setTimeout(() => {
      leaveTimers.current.delete(timer);
      setPopups((current) => current.filter((popup) => popup.key !== key));
    }, LEAVE_MS);
    leaveTimers.current.add(timer);
  }, []);

  const open = useCallback((popup: Popup) => {
    dismiss(popup.key);
    const item = popup.item;
    if (!item) return router.push("/notifications");
    if (marksReadOnOpen(item)) void markNotificationRead(item.id).then(() => pulseNow(), () => undefined);
    router.push(feedItemHref(item, linkSection) ?? "/notifications");
  }, [dismiss, router, linkSection]);

  const urgent = popups.filter((popup) => popup.urgent);
  const normal = popups.filter((popup) => !popup.urgent);

  return (
    <>
      {/* Always rendered, so screen readers announce what is added: urgent ones assertively. */}
      <div className="notification-popups is-urgent" aria-live="assertive" aria-relevant="additions">
        {urgent.map((popup) => <PopupCard key={popup.key} popup={popup} locale={locale} messages={messages} onOpen={open} onDismiss={dismiss} />)}
      </div>
      <div className="notification-popups is-normal" aria-live="polite" aria-relevant="additions">
        {normal.map((popup) => <PopupCard key={popup.key} popup={popup} locale={locale} messages={messages} onOpen={open} onDismiss={dismiss} />)}
      </div>
    </>
  );
}

function PopupCard({ popup, locale, messages, onOpen, onDismiss }: Readonly<{
  popup: Popup;
  locale: Locale;
  messages: Messages;
  onOpen: (popup: Popup) => void;
  onDismiss: (key: string) => void;
}>) {
  const controls = messages.headerControls;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const remaining = useRef(popup.urgent ? URGENT_MS : NORMAL_MS);
  const paused = hovered || focused || Boolean(popup.leaving);

  // Counts down only while not hovered or focused.
  useEffect(() => {
    if (paused) return;
    const started = Date.now();
    const timer = setTimeout(() => onDismiss(popup.key), remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(1_000, remaining.current - (Date.now() - started));
    };
  }, [paused, onDismiss, popup.key]);

  const count = new Intl.NumberFormat(locale).format(popup.count);
  const { title, description } = popup.item
    ? describe(popup.item, messages, locale)
    : { title: (popup.more ? controls.popupMore : controls.popupNew).replace("{count}", count), description: "" };
  const urgentLabel = messages.notificationsCenter.urgentLabel;

  const hover = {
    onMouseEnter: () => setHovered(true),
    onMouseLeave: () => setHovered(false),
    onFocus: () => setFocused(true),
    onBlur: (event: FocusEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
    },
  };

  if (popup.urgent) {
    return (
      <div className={`alert-banner notification-popup${popup.leaving ? " is-leaving" : ""}`} {...hover}>
        <span className="alert-banner-icon" aria-hidden="true">!</span>
        <div className="alert-banner-copy">
          <strong>{urgentLabel} · {title}</strong>
          {description ? <small>{description}</small> : null}
        </div>
        <button type="button" className="btn critical" onClick={() => onOpen(popup)}>{controls.popupOpen}</button>
        <button type="button" className="alert-banner-close" aria-label={controls.popupDismiss} title={controls.popupDismiss} onClick={() => onDismiss(popup.key)}>×</button>
      </div>
    );
  }

  return (
    <div className={`toast show notification-popup${popup.leaving ? " is-leaving" : ""}`} {...hover}>
      <button type="button" className="notification-popup-open" onClick={() => onOpen(popup)} aria-label={description ? `${title}. ${description}. ${controls.popupOpen}` : `${title}. ${controls.popupOpen}`}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          {popup.item ? <NotificationIcon category={popup.item.category} /> : <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" /><path d="M10 21h4" /></>}
        </svg>
        <span>
          <strong>{title}</strong>
          {description ? <small>{description}</small> : null}
        </span>
      </button>
      <button type="button" className="notification-popup-close" aria-label={controls.popupDismiss} title={controls.popupDismiss} onClick={() => onDismiss(popup.key)}>×</button>
    </div>
  );
}
