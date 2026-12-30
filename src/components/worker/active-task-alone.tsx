"use client";

import type { ComponentProps } from "react";
import type { WorkReport } from "@/features/work/model";
import { ActiveReportCard } from "./active-report-card";

/** Tasks started on this device that the server's list does not have yet. */
export function startedHere<T extends WorkReport>(shown: readonly T[], fromServer: readonly WorkReport[]): T[] {
  const known = new Set(fromServer.map((report) => report.id));
  return shown.filter((report) => report.status === "in_progress" && !known.has(report.id));
}

/**
 * A task just started, alone on the page: what the server shows as soon as it has the task (`ActiveTaskView`). The
 * `active-task-alone` class takes the side menu away at the same moment (globals.css), not seconds later with the
 * server's page (user report 2026-12-29).
 */
export function ActiveTaskAlone({ reports, locale, messages, actions }: Readonly<{ reports: readonly WorkReport[] }> & Pick<ComponentProps<typeof ActiveReportCard>, "locale" | "messages" | "actions">) {
  return (
    <section className="active-task-cards active-task-alone" aria-label={messages.operations.lock.title}>
      {reports.map((report) => <ActiveReportCard key={report.id} report={report} behind={null} locale={locale} messages={messages} actions={actions} addTask={null} />)}
    </section>
  );
}
