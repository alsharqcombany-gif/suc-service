"use client";

import { useRouter } from "@/components/offline/router";
import { useCallback, useEffect, useRef, useState, type FocusEvent } from "react";
import { describe, NotificationIcon } from "@/components/admin/general-notifications-feed";
import { feedItemHref, marksReadOnOpen, type FeedLinkSection } from "@/components/admin/feed-item-href";
import { acknowledgeAlarm, fetchOperationalFeed, markNotificationRead } from "@/features/notifications/actions";
import { POPUP_MS, pulseItemId, sortFeed, type FeedItem, type PopupLevel, type PulseArrival } from "@/features/notifications/model";
import { pulseNow, stopAlertSound } from "./notification-pulse";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useContentText } from "@/components/i18n/content-text";

/**
 * Pop-ups for notifications (user requests 2026-12-14, 2026-12-17), fed by the
 * app shell's notification pulse:
 *   - a regular notification: the dark design-system toast at the bottom
 *     corner, for 7 s (`POPUP_MS`);
 *   - an urgent one: the red alert banner at the top centre, for 15 s;
 *   - a critical one (level-3 delay, road incident): the same banner with an
 *     "Acknowledge" button, shown until acknowledged or closed. It comes from
 *     the pulse's `alarm` list, not only from arrivals, so it is shown again
 *     after moving to another page, until closed in this tab session.
 * Hovering or focusing a pop-up pauses its timer. When a pop-up ends, is
 * opened or is closed, its sound stops (a critical alarm stops only when
 * acknowledged). Closing or letting a pop-up end never marks it read and the
 * item stays in the feed; opening it marks it read but never acknowledges.
 * At most `VISIBLE` of each kind are shown; the rest are summed up in one
 * "more" pop-up that opens the feed.
 */

const VISIBLE = 3;
const LEAVE_MS = 320;

type Popup = Readonly<{
  key: string;
  level: PopupLevel;
  /** Null: a summary of `count` notifications, opening the feed. */
  item: FeedItem | null;
  count: number;
  /** When it was shown (ms): its end stops only a sound that started by then. */
  at: number;
  /** A summary after other pop-ups ("{count} more"), not in place of them. */
  more?: boolean;
  leaving?: boolean;
}>;

let sequence = 0;

/** The pop-ups of one kind for an arrival: up to `VISIBLE`, the last replaced by a summary when there are more. */
function popupsFor(items: readonly FeedItem[], missing: number, level: PopupLevel): Popup[] {
  const total = items.length + missing;
  if (total === 0) return [];
  const shown = total > VISIBLE ? items.slice(0, VISIBLE - 1) : items;
  const at = Date.now();
  const popups: Popup[] = shown.map((item) => ({ key: `${item.id}:${sequence += 1}`, level, item, count: 1, at }));
  const rest = total - shown.length;
  if (rest > 0) popups.push({ key: `more:${sequence += 1}`, level, item: null, count: rest, at, more: shown.length > 0 });
  return popups;
}

/** Critical pop-ups closed in this tab session (per account): not shown again while their alarm lasts. */
function closedKey(userId: string) {
  return `suc.critical-closed:${userId}`;
}

function readClosed(userId: string): Set<string> {
  try {
    return new Set(JSON.parse(window.sessionStorage.getItem(closedKey(userId)) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

function writeClosed(userId: string, ids: Iterable<string>) {
  try {
    window.sessionStorage.setItem(closedKey(userId), JSON.stringify([...ids].slice(-200)));
  } catch {
    // Without storage, a closed critical pop-up shows again on the next page.
  }
}

export function NotificationPopups({ arrival, alarm, userId, locale, messages, linkSection }: Readonly<{
  /** The latest pulse arrival; a new array each time. */
  arrival: readonly PulseArrival[] | null;
  /** Critical items not yet acknowledged (the pulse's `alarm`); null until the first pulse. */
  alarm: readonly string[] | null;
  userId: string;
  locale: Locale;
  messages: Messages;
  linkSection: FeedLinkSection;
}>) {
  const [popups, setPopups] = useState<Popup[]>([]);
  const router = useRouter();
  const shown = useRef<Popup[]>([]);
  useEffect(() => { shown.current = popups; }, [popups]);

  // Regular and urgent arrivals: load their details, then show them (newest first, older pop-ups of the same
  // kind make room). Critical ones are shown from `alarm` below.
  useEffect(() => {
    const wanted = (arrival ?? []).filter((entry) => !entry.critical);
    if (wanted.length === 0) return;
    let active = true;
    const add = (found: readonly FeedItem[]) => {
      const urgentIds = new Set(wanted.filter((entry) => entry.urgent).map((entry) => entry.id));
      const isUrgent = (item: FeedItem) => urgentIds.has(pulseItemId(item));
      const urgentItems = found.filter(isUrgent);
      const normalItems = found.filter((item) => !isUrgent(item));
      // Items read or gone since the pulse are left out; if the feed could not load, a summary stands in for them.
      const added = [
        ...popupsFor(urgentItems, found.length === 0 ? urgentIds.size : 0, "urgent"),
        ...popupsFor(normalItems, found.length === 0 ? wanted.length - urgentIds.size : 0, "normal"),
      ];
      if (added.length === 0) return;
      setPopups((current) => {
        const next = [...added, ...current.filter((popup) => !popup.leaving)];
        return [
          ...next.filter((popup) => popup.level === "critical"),
          ...next.filter((popup) => popup.level === "urgent").slice(0, VISIBLE),
          ...next.filter((popup) => popup.level === "normal").slice(0, VISIBLE),
        ];
      });
    };
    void fetchOperationalFeed().then(
      (result) => {
        if (!active) return;
        if (!result.ok) return add([]);
        const ids = new Set(wanted.map((entry) => entry.id));
        const found = sortFeed(result.data.items).filter((item) => !item.read && ids.has(pulseItemId(item)));
        // Everything was read in the meantime: nothing to show.
        if (found.length > 0) add(found);
      },
      () => { if (active) add([]); },
    );
    return () => { active = false; };
  }, [arrival]);

  // Critical pop-ups follow the alarm list: shown (again after a page change) until acknowledged, here or on
  // another device, resolved, or closed in this tab session.
  const alarmKey = alarm ? alarm.join(",") : null;
  const requested = useRef(new Set<string>());
  useEffect(() => {
    if (alarmKey === null) return;
    const alarming = new Set(alarmKey ? alarmKey.split(",") : []);
    const closed = readClosed(userId);
    const kept = [...closed].filter((id) => alarming.has(id));
    if (kept.length !== closed.size) writeClosed(userId, kept);
    const showing = new Set(shown.current.flatMap((popup) => (popup.level === "critical" && popup.item ? [popup.item.id] : [])));
    const missing = [...alarming].filter((id) => !closed.has(id) && !showing.has(id) && !requested.current.has(id));
    if (missing.length === 0) return;
    missing.forEach((id) => requested.current.add(id));
    let active = true;
    const release = () => missing.forEach((id) => requested.current.delete(id));
    void fetchOperationalFeed().then(
      (result) => {
        release();
        if (!active || !result.ok) return;
        const ids = new Set(missing);
        const found = sortFeed(result.data.items).filter((item) => ids.has(item.id));
        if (found.length === 0) return;
        setPopups((current) => {
          const present = new Set(current.flatMap((popup) => (popup.level === "critical" && popup.item ? [popup.item.id] : [])));
          const added = found.filter((item) => !present.has(item.id)).map((item): Popup => ({ key: `${item.id}:${sequence += 1}`, level: "critical", item, count: 1, at: Date.now() }));
          return added.length === 0 ? current : [...added, ...current];
        });
      },
      release,
    );
    return () => { active = false; };
  }, [alarmKey, userId]);

  const leaveTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = leaveTimers.current;
    return () => { for (const timer of timers) clearTimeout(timer); };
  }, []);

  /** Takes pop-ups away (with their animation) and stops their sound (not a newer one's); a critical alarm keeps sounding. */
  const remove = useCallback((keys: readonly string[], at: number) => {
    stopAlertSound({ startedBy: at });
    const gone = new Set(keys);
    setPopups((current) => current.map((popup) => (gone.has(popup.key) ? { ...popup, leaving: true } : popup)));
    const timer = setTimeout(() => {
      leaveTimers.current.delete(timer);
      setPopups((current) => current.filter((popup) => !gone.has(popup.key)));
    }, LEAVE_MS);
    leaveTimers.current.add(timer);
  }, []);

  const phone = usePhoneLayout();
  // A critical pop-up shows only while its alarm lasts (acknowledged here or elsewhere, or resolved: gone).
  const alarming = alarmKey === null ? null : new Set(alarmKey ? alarmKey.split(",") : []);
  const critical = popups.filter((popup) => popup.level === "critical" && popup.item !== null && (alarming === null || alarming.has(popup.item.id)));
  // A phone stacks one alarm and a summary instead of three full banners (UX sweep 2026-12-22).
  const visibleCritical = phone ? 2 : VISIBLE;
  const criticalShown = critical.length > visibleCritical ? critical.slice(0, visibleCritical - 1) : critical;
  const criticalHidden = critical.slice(criticalShown.length);
  const hiddenRef = useRef(criticalHidden);
  useEffect(() => { hiddenRef.current = criticalHidden; });

  /** Closed by the reader (or its time ran out). A critical one stays closed for this tab session; its alarm goes on. */
  const dismiss = useCallback((popup: Popup) => {
    const hidden = hiddenRef.current;
    const items = popup.level !== "critical" ? [] : popup.item ? [popup.item] : hidden.flatMap((entry) => (entry.item ? [entry.item] : []));
    if (items.length > 0) writeClosed(userId, [...readClosed(userId), ...items.map((item) => item.id)]);
    remove(popup.level === "critical" && !popup.item ? hidden.map((entry) => entry.key) : [popup.key], popup.at);
  }, [remove, userId]);

  const open = useCallback((popup: Popup) => {
    const item = popup.item;
    // Opening reads the item but never acknowledges it: a critical pop-up stays until acknowledged or closed.
    if (popup.level !== "critical") remove([popup.key], Date.now());
    if (!item) return router.push("/notifications");
    if (!item.read && marksReadOnOpen(item)) {
      void markNotificationRead(item.id).then(() => pulseNow(), () => undefined);
      setPopups((current) => current.map((entry) => (entry.item?.id === item.id ? { ...entry, item: { ...item, read: true } } : entry)));
    }
    router.push(feedItemHref(item, linkSection) ?? "/notifications");
  }, [remove, router, linkSection]);

  const acknowledge = useCallback((popup: Popup) => {
    const item = popup.item;
    if (!item) return;
    void acknowledgeAlarm(item.id).then((result) => {
      if (!result.ok) return;
      stopAlertSound({ critical: true });
      remove([popup.key], Date.now());
      void pulseNow();
    }, () => undefined);
  }, [remove]);

  const summary: Popup | null = criticalHidden.length > 0
    ? { key: "critical-more", level: "critical", item: null, count: criticalHidden.length, at: criticalHidden[0].at, more: true }
    : null;
  const urgent = [...criticalShown, ...(summary ? [summary] : []), ...popups.filter((popup) => popup.level === "urgent")];
  const normal = popups.filter((popup) => popup.level === "normal");
  const card = (popup: Popup) => (
    <PopupCard key={popup.key} popup={popup} locale={locale} messages={messages} onOpen={open} onDismiss={dismiss} onAcknowledge={acknowledge} />
  );

  return (
    <>
      {/* Always rendered, so screen readers announce what is added: urgent ones assertively. */}
      <div className="notification-popups is-urgent" aria-live="assertive" aria-relevant="additions">{urgent.map(card)}</div>
      <div className="notification-popups is-normal" aria-live="polite" aria-relevant="additions">{normal.map(card)}</div>
    </>
  );
}

function PopupCard({ popup, locale, messages, onOpen, onDismiss, onAcknowledge }: Readonly<{
  popup: Popup;
  locale: Locale;
  messages: Messages;
  onOpen: (popup: Popup) => void;
  onDismiss: (popup: Popup) => void;
  onAcknowledge: (popup: Popup) => void;
}>) {
  const tx = useContentText();
  const controls = messages.headerControls;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const duration = POPUP_MS[popup.level];
  const remaining = useRef(duration ?? 0);
  const paused = hovered || focused || Boolean(popup.leaving);

  // Counts down only while not hovered or focused; a critical pop-up has no timer.
  useEffect(() => {
    if (paused || duration === null) return;
    const started = Date.now();
    const timer = setTimeout(() => onDismiss(popup), remaining.current);
    return () => {
      clearTimeout(timer);
      remaining.current = Math.max(1_000, remaining.current - (Date.now() - started));
    };
  }, [paused, duration, onDismiss, popup]);

  const count = new Intl.NumberFormat(locale).format(popup.count);
  const { title, description } = popup.item
    ? describe(popup.item, messages, locale, tx)
    : { title: (popup.more ? controls.popupMore : controls.popupNew).replace("{count}", count), description: "" };
  const urgentLabel = messages.notificationsCenter.urgentLabel;
  const alarm = messages.notificationsCenter.alarm;

  const hover = {
    onMouseEnter: () => setHovered(true),
    onMouseLeave: () => setHovered(false),
    onFocus: () => setFocused(true),
    onBlur: (event: FocusEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
    },
  };

  if (popup.level === "urgent" || popup.level === "critical") {
    const critical = popup.level === "critical" && popup.item !== null;
    return (
      <div className={`alert-banner notification-popup${popup.leaving ? " is-leaving" : ""}`} {...hover}>
        <span className="alert-banner-icon" aria-hidden="true">!</span>
        <div className="alert-banner-copy">
          <strong>{critical ? alarm.label : urgentLabel} · {title}</strong>
          {description ? <small>{description}</small> : null}
        </div>
        <button type="button" className={`btn ${critical ? "secondary" : "critical"}`} onClick={() => onOpen(popup)}>{controls.popupOpen}</button>
        {critical ? <button type="button" className="btn critical" onClick={() => onAcknowledge(popup)} aria-label={`${alarm.stop}: ${title}`}>{alarm.stop}</button> : null}
        <button type="button" className="alert-banner-close" aria-label={controls.popupDismiss} title={controls.popupDismiss} onClick={() => onDismiss(popup)}>×</button>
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
      <button type="button" className="notification-popup-close" aria-label={controls.popupDismiss} title={controls.popupDismiss} onClick={() => onDismiss(popup)}>×</button>
    </div>
  );
}

/** True on phone widths (the `max-width: 640px` pop-up layout in responsive.css); follows rotation and resizing. */
function usePhoneLayout(): boolean {
  const [phone, setPhone] = useState(false);
  useEffect(() => {
    const query = window.matchMedia("(max-width: 640px)");
    const update = () => setPhone(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return phone;
}
