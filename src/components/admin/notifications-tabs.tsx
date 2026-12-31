"use client";

import { readOrKept } from "@/features/offline/client/reads";
import { useLiveUpdates } from "@/components/layout/live-updates";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useSearchParams } from "next/navigation";
import { useRouter } from "@/components/offline/router";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { LoadMoreButton, usePagedList, type PageResult } from "@/components/layout/load-more";
import { acknowledgeAlarm, fetchEarlierFeed, fetchTodayFeed, markNotificationRead, markNotificationsRead } from "@/features/notifications/actions";
import { cursorAfter, FEED_AREAS, readOnView, touchesFeed, type FeedItem, type FeedParts } from "@/features/notifications/model";
import { feedItemHref, marksReadOnOpen } from "./feed-item-href";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { GeneralNotificationsFeed } from "./general-notifications-feed";
import { AlertSoundToggle, pulseNow, stopAlertSound } from "@/components/layout/notification-pulse";
import { Card } from "@/components/layout/card";
import { useNavBadges } from "@/components/layout/nav-badges";
import { useOffline } from "@/components/offline/offline-provider";
import { badgeText } from "@/features/navigation/model";
import type { SystemRoleKey } from "@/lib/roles";
import { TabBar, tabId } from "@/components/layout/tabs";

type TabKey = "urgent" | "operational" | "accounts";

const REFRESH_MS = 30_000;
/** With a live connection: only for alerts that time raises. */
const LIVE_REFRESH_MS = 120_000;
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
  const result = await readOrKept(`earlier:${key}:${after?.id ?? ""}`, () => fetchEarlierFeed(after ? cursorAfter(after) : { at: Number(key), id: null }));
  return result.ok ? { ok: true, items: result.items, hasMore: result.hasMore } : { ok: false };
}

type Props = Readonly<{
  locale: Locale;
  /** Today and the first Earlier page; null when this page has no feed source (shows the empty state, no polling). */
  initialFeed: FeedParts | null;
  /** The signed-in account: Earlier pages are kept for the tab under it (no cache without it). */
  viewerId?: string;
  /** With `showAccounts`: the account's role, for the count of requests awaiting review (the sidebar's own). */
  viewerRole?: SystemRoleKey | null;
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
  /** Before the sound switch: the Admin's "Add notification" button. */
  headerAction?: ReactNode;
  /** Section whose Communications and Support pages items open ("admin" by default). */
  linkSection?: "admin" | "followup" | "applications" | "supervisor" | "field";
}>;

export function NotificationsTabs({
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
  viewerRole = null,
  headerAction,
}: Props) {
  // The open tab is the URL's (`?tab=`), so a link opens the account requests directly, from this page too (2026-12-23).
  const requestedTab = useSearchParams().get("tab");
  const activeTab: TabKey = requestedTab === "urgent" || (requestedTab === "accounts" && showAccounts) ? requestedTab : "operational";
  const selectTab = (tab: TabKey) => {
    const url = new URL(window.location.href);
    if (tab === "operational") url.searchParams.delete("tab");
    else url.searchParams.set("tab", tab);
    window.history.replaceState(null, "", url);
  };
  const router = useRouter();
  // Today's part, polled; the Earlier section is read page by page (`usePagedList`, keyed by the start of
  // today so a new day starts it again) and never polled: new items always arrive in Today.
  const [feed, setFeed] = useState<FeedParts | null>(initialFeed);
  const [feedFailed, setFeedFailed] = useState(initialFeedFailed);
  const feedEnabled = initialFeed !== null || initialFeedFailed;
  const allTabs: ReadonlyArray<{ key: TabKey; label: string; icon: ReactNode }> = [
    { key: "urgent", label: urgentLabel, icon: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4 2.5 20h19L12 4Z" /><path d="M12 10v4M12 17h.01" /></svg> },
    { key: "operational", label: operationalLabel, icon: <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4l2-2Z" /><path d="M10 20a2 2 0 0 0 4 0" /></svg> },
    { key: "accounts", label: accountRequestsLabel, icon: <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="10" cy="8" r="4" /><path d="M3 20a7 7 0 0 1 12.5-4.3M19 14v6M16 17h6" /></svg> },
  ];
  const tabs = allTabs.filter((tab) => tab.key !== "accounts" || showAccounts);
  // Kept current while the page is visible: when a change touches the feed, and on a timer.
  useLiveUpdates(FEED_AREAS, async () => {
    const result = await readOrKept("today", fetchTodayFeed).catch(() => null);
    if (result?.ok) setFeed(result.data);
    setFeedFailed(!result?.ok);
  }, {
    enabled: feedEnabled,
    match: (signal) => !viewerId || touchesFeed(signal, viewerId.toLowerCase()),
    minGapMs: 1_000,
    wideGapMs: 3_000,
    baseMs: REFRESH_MS,
    liveMs: LIVE_REFRESH_MS,
  });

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
  // What was new at any moment of this visit: it keeps its "new" look and its place in the tabs' counts after the
  // page has marked it read, also when the feed is read again (adjusted while rendering, so nothing flashes).
  const [fresh, setFresh] = useState<ReadonlySet<string>>(() => new Set());
  const arrived = readOnView([...(feed?.today ?? NO_ITEMS), ...earlierPages.items]).filter((id) => !fresh.has(id) && !markedBefore.get(id)?.read);
  if (arrived.length > 0) setFresh(new Set([...fresh, ...arrived]));
  const withState = useCallback((loaded: FeedItem): FeedItem => {
    const item = loaded.read && fresh.has(loaded.id) ? { ...loaded, read: false } : loaded;
    const before = markedBefore.get(item.id);
    const override = overrides.get(item.id);
    let shown = before === undefined ? item : { ...item, ...(before.read ? { read: true } : {}), ...(before.acked ? { acked: true } : {}) };
    if (override) shown = { ...shown, read: override.read, ...(override.acked === undefined ? {} : { acked: override.acked }) };
    return shown;
  }, [fresh, markedBefore, overrides]);
  const todayItems = useMemo(() => (feed?.today ?? NO_ITEMS).map(withState), [feed, withState]);
  // An item whose time moved to today (a new message in a conversation, new ticket activity) shows in Today only.
  const earlierItems = useMemo(() => {
    const inToday = new Set(todayItems.map((item) => item.id));
    return earlierPages.items.filter((item) => !inToday.has(item.id)).map(withState);
  }, [earlierPages.items, todayItems, withState]);
  const shownItems = useMemo(() => [...todayItems, ...earlierItems], [todayItems, earlierItems]);

  // New items on each tab (user request 2026-12-23), by the sidebar badge's rule: messages and tickets have their own
  // badges. A tab's count stays while the tab is open and goes when the reader leaves it for another one.
  const newOn = (tab: TabKey) => tab === "accounts" ? [] : readOnView(tab === "urgent" ? shownItems.filter((item) => item.priority === "urgent") : shownItems);
  const [seenOn, setSeenOn] = useState<Readonly<{ tab: TabKey; urgent?: ReadonlySet<string>; operational?: ReadonlySet<string> }>>({ tab: activeTab });
  if (seenOn.tab !== activeTab) setSeenOn({ ...seenOn, [seenOn.tab]: new Set(newOn(seenOn.tab)), tab: activeTab });
  // Account requests: everything awaiting review, the same number the sidebar adds.
  const accountRequests = useNavBadges(showAccounts && viewerId !== undefined, viewerId ?? "", viewerRole)?.accountRequests;
  const tabCount = (tab: TabKey) => badgeText(tab === "accounts" ? accountRequests : newOn(tab).filter((id) => !seenOn[tab]?.has(id)).length) ?? undefined;

  // Opening this page marks every unread item it shows as read (user requirements 2026-12-15, 2026-12-17), including
  // items that arrive while it stays open. They keep their "new" look for this visit; the sidebar badge,
  // the header bell and the sound stop counting them on the next pulse. Reading never acknowledges a critical alarm. Items that arrive while the page
  // is open are marked only after the pulse has run, so their sound and pop-up still play. Messages and
  // support tickets are read where they open (Communications / Technical Support), so their red badges
  // keep counting them: opening this page never changes the Messages badge (user decision 2026-12-17).
  const online = useOffline()?.state.online ?? true;
  const sentRead = useRef<Set<string>>(new Set());
  const openedFeed = useRef(false);
  useEffect(() => {
    // Without a connection nothing is marked; it is when the connection returns.
    if (!feed || !online || document.visibilityState !== "visible") return;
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
  }, [feed, shownItems, activeTab, online]);

  const setState = (id: string, state: Readonly<{ read: boolean; acked?: boolean }>) => setOverrides((current) => new Map(current).set(id, { ...current.get(id), ...state }));

  /** Optimistic: shown as read at once, stored on the server, undone if that fails. Never acknowledges (2026-12-17). */
  function markAsRead(item: FeedItem) {
    const { id, read } = item;
    if (!online) return;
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
          {headerAction}
          <AlertSoundToggle messages={notificationsMessages} />
          <TabBar
            idPrefix="notifications"
            label={tabListLabel}
            tabs={tabs.map((tab) => ({ key: tab.key, label: tab.label, icon: tab.icon, count: tabCount(tab.key), hint: tab.label, controls: tab.key === "accounts" ? "accounts-notifications-panel" : "notifications-feed-panel" }))}
            active={activeTab}
            onSelect={selectTab}
          />
          </div>
        )}
      />
      {/* The page's own feed, like a social app's notifications page: the page scrolls and "Load more" ends the list
          (UI review 2026-12-22: a capped list card left half of the screen empty under it). */}
      <Card as="article" kind="page" className="notification-center-panel"><section
          className="notifications-tab-panel"
          id="notifications-feed-panel"
          role="tabpanel"
          aria-labelledby={tabId("notifications", activeTab === "accounts" ? tabs[0].key : activeTab)}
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
        </section>{showAccounts && <section
          className="notifications-tab-panel"
          id="accounts-notifications-panel"
          role="tabpanel"
          aria-labelledby={tabId("notifications", "accounts")}
          tabIndex={0}
          hidden={activeTab !== "accounts"}
        >
          {accountRequestsContent}
        </section>}</Card>
    </>
  );
}
