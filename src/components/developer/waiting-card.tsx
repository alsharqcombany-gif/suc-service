"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { fill, SAUDI_TIME_ZONE } from "@/components/fleet/format";
import { useContentText } from "@/components/i18n/content-text";
import { Card } from "@/components/layout/card";
import { useLiveUpdates } from "@/components/layout/live-updates";
import { ProgressiveList } from "@/components/layout/load-more";
import { fetchDeveloperWaiting } from "@/features/developer/actions";
import { waitingHref, type DeveloperWaiting, type WaitingItem, type WaitingKind } from "@/features/developer/waiting";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { ToneIcon, type HealthTone } from "./health-charts";

/** Password recovery requests send the Developer no signal, so the list is also read on a timer. */
const REFRESH_MS = 60_000;

const ICONS: Record<WaitingKind, ReactNode> = {
  recovery: <><circle cx="8" cy="15" r="4.5" /><path d="m11.2 11.8 8.3-8.3M16 7l3 3" /></>,
  ticket: <><path d="M4 13v-2a8 8 0 0 1 16 0v2" /><rect x="3" y="12" width="4" height="7" rx="2" /><rect x="17" y="12" width="4" height="7" rx="2" /></>,
  registration: <><circle cx="10" cy="8" r="4" /><path d="M3 20c0-3.5 3-6 7-6s7 2.5 7 6M19 8v6M16 11h6" /></>,
  problem: <><path d="M12 4 2.8 20h18.4L12 4Z" /><path d="M12 10v4M12 17h.01" /></>,
};

const toneOf = (item: WaitingItem): HealthTone => (item.critical ? "tone-danger" : item.kind === "recovery" || item.kind === "problem" ? "tone-warning" : "tone-neutral");

/** What waits for the Developer: each row opens its exact record. Kept current while the page is open. */
export function DeveloperWaitingCard({ locale, messages, initial }: Readonly<{ locale: Locale; messages: Messages; initial: DeveloperWaiting }>) {
  const copy = messages.developerPage.waiting;
  const tx = useContentText();
  // A page rendered again brings a newer list than the one read here.
  const [read, setRead] = useState({ initial, waiting: initial });
  const waiting = read.initial === initial ? read.waiting : initial;
  useLiveUpdates(["system", "accounts", "support"], async () => {
    const latest = await fetchDeveloperWaiting().catch(() => null);
    if (latest) setRead({ initial, waiting: latest });
  }, { baseMs: REFRESH_MS, liveMs: REFRESH_MS, minGapMs: 1_500 });
  const time = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: SAUDI_TIME_ZONE });

  const title = (item: WaitingItem) => (item.problem ? messages.developerPage.events.kinds[item.problem].title : item.subject !== null ? tx(item.subject) : item.name);
  const note = (item: WaitingItem) => [
    fill(copy.kinds[item.kind], { number: item.number === null ? "" : `\u2066#${item.number}\u2069` }),
    item.subject !== null ? item.name : null,
    item.role ? messages.navigation.roles[item.role] : null,
  ].filter(Boolean).join(" · ");

  return (
    <Card as="article" className="developer-waiting-panel" titleId="developer-waiting-title" title={copy.title} description={copy.description} aria-labelledby="developer-waiting-title">
      {waiting.incomplete ? <p className="notice tone-warning" role="status">{copy.incomplete}</p> : null}
      {waiting.items.length > 0 ? (
        <ProgressiveList className="developer-waiting-list" id="developer-waiting-list" pageSize={5} locale={locale} messages={messages}>
          {waiting.items.map((item) => (
            <Link key={`${item.kind}:${item.id}`} className="developer-waiting-row" href={waitingHref(item)}>
              <ToneIcon tone={toneOf(item)}>{ICONS[item.kind]}</ToneIcon>
              <span>
                <strong>{title(item)}</strong>
                <small>{note(item)}</small>
                <small><time dateTime={item.at}>{time.format(new Date(item.at))}</time></small>
              </span>
            </Link>
          ))}
        </ProgressiveList>
      ) : waiting.incomplete ? null : <div className="empty-state centered developer-empty"><strong>{copy.empty}</strong><p>{copy.emptyNote}</p></div>}
    </Card>
  );
}
