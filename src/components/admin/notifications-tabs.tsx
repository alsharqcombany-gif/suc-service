"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { LoadMoreButton, usePagedList, type PageResult } from "@/components/layout/load-more";
import { acknowledgeAlarm, fetchEarlierFeed, fetchTodayFeed, markNotificationRead, markNotificationsRead } from "@/features/notifications/actions";
import { cursorAfter, readOnView, type FeedItem, type FeedParts } from "@/features/notifications/model";
import { feedItemHref, marksReadOnOpen } from "./feed-item-href";
import type { Direction, Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { GeneralNotificationsFeed } from "./general-notifications-feed";
import { AlertSoundToggle, pulseNow, stopAlertSound } from "@/components/layout/notification-pulse";

type TabKey = "urgent" | "operational" | "accounts";

const REFRESH_MS = 30_000;
const NO_ITEMS: readonly FeedItem[] = [];

/**
 * Items this browser tab marked read or acknowledged on an earlier visit. Earlier pages restored from
 * the tab's page cache were kept as they were first loaded; this keeps them shown as they are now.
 * Memory only, for the tab.
 */
const readInTab = new Map<string, Readonly<{ read?: true; acked?: true }>>();
const remember = (id: string, change: Readonly<{ read?: true; acked?: true }>) => readInTab.set(id, { ...readInTab.get(id), ...change });

async function fetchEarlierPage(after: FeedItem | null, key: string): Promise<PageResult<FeedItem>> {
  // The first page starts where today started (the list's key); the next ones after the last item shown.
  const result = await fetchEarlierFeed(after ? cursorAfter(after) : { at: Number(key), id: null });
  return result.ok ? { ok: true, items: result.items, hasMore: result.hasMore } : { ok: false };
}

type Props = Readonly<{
  direction: Direction;
  locale: Locale;
  /** Today and the first Earlier page; null when this page has no feed source (shows the empty state, no polling). */
  initialFeed: FeedParts | null;
  /** The signed-in account: Earlier pages are kept for the tab under it (no cache without it). */
  viewerId?: string;
  /** The first load failed: show the notice and keep retrying. */
  initialFeedFailed?: boolean;
  tabListLabel: string;
  operationalLabel: string;
  urgentLabel: string;
  accountRequestsLabel: string;
  notificationsMessages: Messages;
  accountRequestsContent?: ReactNode;
  showAccounts?: boolean;
  title?: string;
  description?: string;
  /** Section whose Communications and Support pages items open ("admin" by default). */
  linkSection?: "admin" | "followup" | "supervisor" | "field";
}>;

export function NotificationsTabs({
  direction,
  locale,
  initialFeed,
  initialFeedFailed = false,
  tabListLabel,
  operationalLabel,
  urgentLabel,
  accountRequestsLabel,
  notificationsMessages,
  accountRequestsContent,
  showAccounts = true,
  title,
  description,
  linkSection = "admin",
  viewerId,
}: Props) {
  const [activeTab, setActiveTab] = useState<TabKey>("operational");
  const router = useRouter();
  // Today's part, polled; the Earlier section is read page by page (`usePagedList`, keyed by the start of
  // today so a new day starts it again) and never polled: new items always arrive in Today.
  const [feed, setFeed] = useState<FeedParts | null>(initialFeed);
  const [feedFailed, setFeedFailed] = useState(initialFeedFailed);
  const feedEnabled = initialFeed !== null || initialFeedFailed;
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const allTabs: ReadonlyArray<{ key: TabKey; label: string; icon: ReactNode }> = [
    { key: "urgent", label: urgentLabel, icon: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 2.5 20h19L12 4Z" /><path d="M12 10v4M12 17h.01" /></svg> },
    { key: "operational", label: operationalLabel, icon: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4l2-2Z" /><path d="M10 20a2 2 0 0 0 4 0" /></svg> },
    { key: "accounts", label: accountRequestsLabel, icon: <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="8" r="4" /><path d="M3 20a7 7 0 0 1 12.5-4.3M19 14v6M16 17h6" /></svg> },
  ];
  const tabs = allTabs.filter((tab) => tab.key !== "accounts" || showAccounts);
  // Keep the feed current while the page is visible.
  useEffect(() => {
    if (!feedEnabled) return;
    let cancelled = false;
    const refresh = async () => {
      if (document.visibilityState !== "visible") return;
      const result = await fetchTodayFeed().catch(() => null);
      if (cancelled) return;
      if (result?.ok) {
        setFeed(result.data);
        setFeedFailed(false);
      } else {
        setFeedFailed(true);
      }
    };
    const timer = window.setInterval(refresh, REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [feedEnabled]);

  const earlierPages = usePagedList<FeedItem>({
    initial: initialFeed?.earlier?.items ?? NO_ITEMS,
    initialHasMore: initialFeed?.earlier?.hasMore ?? false,
    fetchPage: fetchEarlierPage,
    filterKey: String(feed?.todayStart ?? 0),
    initialKey: String(initialFeed?.todayStart ?? 0),
    cacheKey: viewerId ? `notifications:${viewerId}` : undefined,
  });

  // Read and acknowledged states changed here (optimistic), over both sections; and what earlier visits marked.
  const [overrides, setOverrides] = useState<ReadonlyMap<string, Readonly<{ read: boolean; acked?: boolean }>>>(() => new Map());
  const [markedBefore] = useState(() => new Map(readInTab));
  const withState = useCallback((item: FeedItem): FeedItem => {
    const before = markedBefore.get(item.id);
    const override = overrides.get(item.id);
    let shown = before === undefined ? item : { ...item, ...(before.read ? { read: true } : {}), ...(before.acked ? { acked: true } : {}) };
    if (override) shown = { ...shown, read: override.read, ...(override.acked === undefined ? {} : { acked: override.acked }) };
    return shown;
  }, [markedBefore, overrides]);
  const todayItems = useMemo(() => (feed?.today ?? NO_ITEMS).map(withState), [feed, withState]);
  // An item whose time moved to today (a new message in a conversation, new ticket activity) shows in Today only.
  const earlierItems = useMemo(() => {
    const inToday = new Set(todayItems.map((item) => item.id));
    return earlierPages.items.filter((item) => !inToday.has(item.id)).map(withState);
  }, [earlierPages.items, todayItems, withState]);
  const shownItems = useMemo(() => [...todayItems, ...earlierItems], [todayItems, earlierItems]);

  // Opening this page marks every unread item it shows as read (user requirements 2026-12-15, 2026-12-17), including
  // items that arrive while it stays open. They keep their "new" look for this visit; the sidebar badge,
  // the header bell and the sound stop counting them on the next pulse. Reading never acknowledges a critical alarm. Items that arrive while the page
  // is open are marked only after the pulse has run, so their sound and pop-up still play. Messages and
  // support tickets are read where they open (Communications / Technical Support), so their red badges
  // keep counting them: opening this page never changes the Messages badge (user decision 2026-12-17).
  const sentRead = useRef<Set<string>>(new Set());
  const openedFeed = useRef(false);
  useEffect(() => {
    if (!feed || document.visibilityState !== "visible") return;
    const arrivedWhileOpen = openedFeed.current;
    openedFeed.current = true;
    // Only what the open tab displays (2026-12-17): nothing behind the account-requests tab, only urgent items on the urgent tab.
    const displayed = activeTab === "accounts" ? [] : activeTab === "urgent" ? shownItems.filter((item) => item.priority === "urgent") : shownItems;
    const ids = readOnView(displayed).filter((id) => !sentRead.current.has(id)).slice(0, 100);
    if (ids.length === 0) return;
    ids.forEach((id) => sentRead.current.add(id));
    const release = () => ids.forEach((id) => sentRead.current.delete(id));
    void (arrivedWhileOpen ? pulseNow() : Promise.resolve())
      .then(() => markNotificationsRead(ids))
      .then((result) => {
        if (!result.ok) release();
        else ids.forEach((id) => remember(id, { read: true }));
      })
      .catch(release);
  }, [feed, shownItems, activeTab]);

  const setState = (id: string, state: Readonly<{ read: boolean; acked?: boolean }>) => setOverrides((current) => new Map(current).set(id, { ...current.get(id), ...state }));

  /** Optimistic: shown as read at once, stored on the server, undone if that fails. Never acknowledges (2026-12-17). */
  function markAsRead(item: FeedItem) {
    const { id, read } = item;
    setState(id, { read: true });
    void markNotificationRead(id)
      .then((result) => {
        if (!result.ok) return setState(id, { read });
        remember(id, { read: true });
        void pulseNow();
      })
      .catch(() => setState(id, { read }));
  }

  /**
   * "Acknowledge" on a critical item's alarm: stops its alarm (every tab, after the pulse) and its pop-up.
   * Its read state and the delay itself are left as they are (four separate actions, 2026-12-17).
   */
  function acknowledge(item: FeedItem) {
    const { id, read, acked } = item;
    setState(id, { read, acked: true });
    void acknowledgeAlarm(id)
      .then((result) => {
        if (!result.ok) return setState(id, { read, acked: acked ?? false });
        remember(id, { acked: true });
        stopAlertSound({ critical: true });
        void pulseNow();
      })
      .catch(() => setState(id, { read, acked: acked ?? false }));
  }

  /**
   * Opening an item reads it (a message or a ticket is marked read where it opens; shown read here at once).
   * It never acknowledges a critical alarm.
   */
  function openItem(item: FeedItem) {
    if (!marksReadOnOpen(item)) setState(item.id, { read: true });
    else if (!item.read) markAsRead(item);
    const href = feedItemHref(item, linkSection);
    if (href) router.push(href);
  }

  function handleKeyDown(event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) {
    const isForward = direction === "rtl" ? event.key === "ArrowLeft" : event.key === "ArrowRight";
    const isBackward = direction === "rtl" ? event.key === "ArrowRight" : event.key === "ArrowLeft";
    let nextIndex: number | undefined;

    if (isForward) nextIndex = (currentIndex + 1) % tabs.length;
    if (isBackward) nextIndex = (currentIndex - 1 + tabs.length) % tabs.length;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = tabs.length - 1;
    if (nextIndex === undefined) return;

    event.preventDefault();
    setActiveTab(tabs[nextIndex].key);
    tabRefs.current[nextIndex]?.focus();
  }

  return (
    <>
      <DashboardHeader
        title={title ?? notificationsMessages.notificationsCenter.title}
        description={description ?? notificationsMessages.notificationsCenter.description}
        messages={notificationsMessages}
        showControls={false}
        showHeaderImage={false}
        action={(
          <div className="notification-actions">
          <AlertSoundToggle messages={notificationsMessages} />
          <div className="notification-tabs" role="tablist" aria-label={tabListLabel}>
            {tabs.map((tab, index) => (
              <button
                key={tab.key}
                ref={(element) => { tabRefs.current[index] = element; }}
                className={`btn compact ${activeTab === tab.key ? "primary" : "secondary"}`}
                id={`${tab.key}-notifications-tab`}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.key}
                aria-controls={tab.key === "accounts" ? "accounts-notifications-panel" : "notifications-feed-panel"}
                tabIndex={activeTab === tab.key ? 0 : -1}
                onClick={() => setActiveTab(tab.key)}
                onKeyDown={(event) => handleKeyDown(event, index)}
                title={tab.label}
              >
                {tab.icon}{tab.label}
              </button>
            ))}
          </div>
          </div>
        )}
      />
      <article className="panel notification-center-panel">
        <section
          className="notifications-tab-panel"
          id="notifications-feed-panel"
          role="tabpanel"
          aria-labelledby={`${activeTab}-notifications-tab`}
          tabIndex={0}
          hidden={activeTab === "accounts"}
        >
          {feedFailed ? <p className="notice tone-warning" role="status">{notificationsMessages.notificationsCenter.loadError}</p> : null}
          <GeneralNotificationsFeed
            messages={notificationsMessages}
            locale={locale}
            today={feedEnabled ? todayItems : null}
            earlier={earlierItems}
            earlierHasMore={earlierPages.hasMore || earlierPages.loading || earlierPages.failed}
            earlierFooter={earlierPages.hasMore || earlierPages.loading || earlierPages.failed ? (
              <LoadMoreButton
                messages={notificationsMessages}
                onClick={earlierPages.more} fit={earlierPages.fit}
                pending={earlierPages.pending || earlierPages.loading}
                failed={earlierPages.failed}
                controls="notifications-earlier-items"
              />
            ) : null}
            generatedAt={feed?.generatedAt ?? new Date(0).toISOString()}
            urgentOnly={activeTab === "urgent"}
            onOpen={openItem}
            onAcknowledge={acknowledge}
          />
        </section>
        {showAccounts && <section
          className="notifications-tab-panel"
          id="accounts-notifications-panel"
          role="tabpanel"
          aria-labelledby="accounts-notifications-tab"
          tabIndex={0}
          hidden={activeTab !== "accounts"}
        >
          {accountRequestsContent}
        </section>}
      </article>
    </>
  );
}
