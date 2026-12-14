"use client";

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { fetchOperationalFeed, markNotificationRead } from "@/features/notifications/actions";
import type { Feed, FeedItem } from "@/features/notifications/model";
import { feedItemHref, marksReadOnOpen } from "./feed-item-href";
import type { Direction, Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { GeneralNotificationsFeed } from "./general-notifications-feed";
import { AlertSoundToggle } from "@/components/layout/notification-pulse";

type TabKey = "urgent" | "operational" | "accounts";

const REFRESH_MS = 30_000;

type Props = Readonly<{
  direction: Direction;
  locale: Locale;
  /** Live operational feed; null when this page has no feed source (shows the empty state, no polling). */
  initialFeed: Feed | null;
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
}: Props) {
  const [activeTab, setActiveTab] = useState<TabKey>("operational");
  const router = useRouter();
  const [feed, setFeed] = useState<Feed | null>(initialFeed);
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
      const result = await fetchOperationalFeed().catch(() => null);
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

  const setRead = (id: string, read: boolean) => setFeed((current) => current && {
    ...current,
    items: current.items.map((item) => (item.id === id ? { ...item, read } : item)),
  });

  /** Optimistic: shown as read at once, stored on the server, undone if that fails. */
  function markAsRead(id: string) {
    setRead(id, true);
    void markNotificationRead(id)
      .then((result) => { if (!result.ok) setRead(id, false); })
      .catch(() => setRead(id, false));
  }

  /** A message or a ticket is marked read where it opens (shown read here at once); anything else is marked read here. */
  function openItem(item: FeedItem) {
    if (!marksReadOnOpen(item)) setRead(item.id, true);
    else if (!item.read) markAsRead(item.id);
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
            items={feed?.items ?? (feedEnabled ? [] : null)}
            generatedAt={feed?.generatedAt ?? new Date(0).toISOString()}
            urgentOnly={activeTab === "urgent"}
            onOpen={openItem}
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
