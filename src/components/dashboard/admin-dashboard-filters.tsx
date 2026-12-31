"use client";

import { useRouter } from "@/components/offline/router";
import { useServerView } from "@/components/offline/server-link";
import { useRefreshButton } from "@/components/layout/use-safe-refresh";
import { useEffect, useState, useTransition } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { DASHBOARD_PERIODS, DEFAULT_PERIOD, type DashboardPeriod } from "@/features/monitor/dashboard";
import type { AdminDashboardFilter } from "@/features/monitor/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { useContentText } from "@/components/i18n/content-text";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  branches: readonly Readonly<{ id: string; name: string }>[];
  filter: AdminDashboardFilter;
  generatedAt: string;
}>;

const CLOCK_TICK_MS = 30_000;

/**
 * Admin dashboard branch and period filters. The figures are computed on the
 * server, so a change updates the URL (`?branch=&period=`) and re-renders.
 */
export function AdminDashboardFilters({ locale, messages, branches, filter, generatedAt }: Props) {
  const tx = useContentText();
  const copy = messages.monitor.dashboard;
  const router = useRouter();
  const format = formatters(locale);
  const generated = Date.parse(generatedAt);
  const [pending, startTransition] = useTransition();
  const openView = useServerView();
  const refreshNow = useRefreshButton(startTransition);
  const [tick, setTick] = useState(generated);
  const clock = Math.max(tick, generated);

  useEffect(() => {
    const timer = window.setInterval(() => setTick(Date.now()), CLOCK_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);

  function apply(branchId: string, period: DashboardPeriod) {
    const url = new URL(window.location.href);
    if (branchId) url.searchParams.set("branch", branchId); else url.searchParams.delete("branch");
    if (period !== DEFAULT_PERIOD) url.searchParams.set("period", String(period)); else url.searchParams.delete("period");
    const href = `${url.pathname}${url.search}`;
    openView(href, () => startTransition(() => router.replace(href, { scroll: false })));
  }

  const periodLabel: Record<DashboardPeriod, string> = { 7: copy.last7, 30: copy.last30, 90: copy.last90 };
  const updated = fill(copy.updated, { time: format.ago(generatedAt, clock) });

  return (
    <div className="intro-filter-controls" aria-busy={pending}>
      {/* is-filtered: a non-default choice, marked by a dot where the filter is shown as an icon (phones). */}
      <label className={`intro-filter-select${filter.branchId ? " is-filtered" : ""}`}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 21h18M5 21V7l7-4 7 4v14M9 10h1M14 10h1M9 14h1M14 14h1M10 21v-4h4v4" /></svg>
        <select aria-label={copy.branch} value={filter.branchId} disabled={pending} onChange={(event) => apply(event.currentTarget.value, filter.period)}>
          <option value="">{copy.allBranches}</option>
          {branches.map((branch) => <option key={branch.id} value={branch.id}>{tx(branch.name)}</option>)}
        </select>
      </label>
      <label className={`intro-filter-select${filter.period !== DEFAULT_PERIOD ? " is-filtered" : ""}`}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M16 3v4M8 3v4M3 10h18" /></svg>
        <select aria-label={copy.period} value={filter.period} disabled={pending} onChange={(event) => apply(filter.branchId, Number(event.currentTarget.value) as DashboardPeriod)}>
          {DASHBOARD_PERIODS.map((days) => <option key={days} value={days}>{periodLabel[days]}</option>)}
        </select>
      </label>
      <button type="button" className="intro-last-updated followup-refresh" onClick={refreshNow} disabled={pending} title={copy.refresh} aria-label={`${copy.refresh} · ${updated}`}>
        <svg viewBox="0 0 24 24" aria-hidden="true" className={pending ? "is-spinning" : undefined}><path d="M20 7v5h-5M4 17v-5h5" /><path d="M5.6 9a7 7 0 0 1 11.6-2L20 12M4 12l2.8 5a7 7 0 0 0 11.6-2" /></svg>
        <span aria-live="polite">{pending ? copy.refreshing : updated}</span>
      </button>
    </div>
  );
}
