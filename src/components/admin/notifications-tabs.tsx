"use client";

import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import type { Direction } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { GeneralNotificationsFeed } from "./general-notifications-feed";

type TabKey = "urgent" | "operational" | "accounts";

type Props = Readonly<{
  direction: Direction;
  tabListLabel: string;
  operationalLabel: string;
  urgentLabel: string;
  accountRequestsLabel: string;
  notificationsMessages: Messages;
  accountRequestsContent?: ReactNode;
  showAccounts?: boolean;
  showSampleEvents?: boolean;
  title?: string;
  description?: string;
}>;

export function NotificationsTabs({
  direction,
  tabListLabel,
  operationalLabel,
  urgentLabel,
  accountRequestsLabel,
  notificationsMessages,
  accountRequestsContent,
  showAccounts = true,
  showSampleEvents = true,
  title,
  description,
}: Props) {
  const [activeTab, setActiveTab] = useState<TabKey>("operational");
  const [readEventIds, setReadEventIds] = useState<ReadonlySet<string>>(() => new Set());
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const allTabs: ReadonlyArray<{ key: TabKey; label: string }> = [
    { key: "urgent", label: urgentLabel },
    { key: "operational", label: operationalLabel },
    { key: "accounts", label: accountRequestsLabel },
  ];
  const tabs = allTabs.filter((tab) => tab.key !== "accounts" || showAccounts);
  function markAsRead(eventId: string) {
    setReadEventIds((current) => {
      if (current.has(eventId)) return current;
      const next = new Set(current);
      next.add(eventId);
      return next;
    });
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
              >
                {tab.label}
              </button>
            ))}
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
          <GeneralNotificationsFeed
            messages={notificationsMessages}
            urgentOnly={activeTab === "urgent"}
            readEventIds={readEventIds}
            onMarkRead={markAsRead}
            empty={!showSampleEvents}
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
