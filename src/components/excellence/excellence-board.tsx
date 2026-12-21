"use client";

import { browserLiveEnv } from "@/components/layout/live-updates";
import { pageReadAt, refreshPage } from "@/components/layout/page-refresh";
import { LiveTask, type LiveState } from "@/features/live/task";
import { Avatar } from "@/components/people/avatar";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { fill, formatters } from "@/components/fleet/format";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { EXCELLENCE_EVENT, excellenceTopic, type CompletionState, type DailyLevel, type ExcellenceBoard as Board } from "@/features/excellence/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Card } from "@/components/layout/card";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  branchId: string;
  branchName: string | null;
  viewerId: string;
  board: Board;
  /** When the server built this board (epoch ms). */
  updatedAt: number;
  /** Current Riyadh month and day, already formatted. */
  monthLabel: string;
  dayLabel: string;
}>;

/** Fallback refresh while the page is visible, in case a change signal is missed. */
const FALLBACK_REFRESH_MS = 120_000;
const LIVE_REFRESH_MS = 300_000;
/** Several changes in a burst (finish + review) cause one reload. */
const REFRESH_GAP_MS = 5_000;
/** A page in the background this long leaves the channel. */
const HIDDEN_MS = 60_000;

const LEVEL_TONE: Record<DailyLevel, string> = {
  excellent: "tone-success",
  veryGood: "tone-brand",
  good: "tone-info",
  needsImprovement: "tone-warning",
  awaitingRating: "tone-neutral",
  noActivity: "tone-neutral",
};
const STATE_TONE: Record<CompletionState, string> = {
  inProgress: "tone-info",
  awaitingReview: "tone-warning",
  reviewed: "tone-success",
  notStarted: "tone-neutral",
};

function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part.charAt(0)).join(" ") || "?";
}

/**
 * Excellence & evaluation dashboard: the branch's top 3 this month and
 * today's ranking of every Worker in the branch. Data comes from the server,
 * scoped to the viewer's server-held branch. A private Realtime broadcast for
 * the branch ("excellence:<branch id>", no data in it) triggers a server
 * reload, so every Worker in the branch sees the same, current results.
 */
export function ExcellenceBoard({ locale, messages, branchId, branchName, viewerId, board, updatedAt, monthLabel, dayLabel }: Props) {
  const copy = messages.excellence.board;
  const router = useRouter();
  const format = formatters(locale);
  const [live, setLive] = useState<"connecting" | "live" | "offline">("connecting");

  // The branch's own channel, joined only while the page is looked at. Reads are spread over a moment
  // (every Worker of the branch hears the same change) and kept apart; the timer covers a lost connection.
  useEffect(() => {
    let status: LiveState = "waiting";
    const task = new LiveTask(browserLiveEnv(() => status), {
      wants: () => true,
      run: () => refreshPage(() => router.refresh()),
      minGapMs: REFRESH_GAP_MS,
      baseMs: FALLBACK_REFRESH_MS,
      liveMs: LIVE_REFRESH_MS,
      freshAt: pageReadAt,
    }, Date.now());
    const supabase = createSupabaseBrowserClient();
    let channel: RealtimeChannel | null = null;
    let run = 0;
    let missed = false;
    let hidden: number | undefined;
    const setStatus = (next: LiveState) => {
      status = next;
      if (next !== "waiting") setLive(next === "live" ? "live" : "offline");
      task.update();
    };
    const leave = () => {
      run += 1;
      if (channel) void supabase.removeChannel(channel);
      channel = null;
    };
    const join = async () => {
      const current = ++run;
      await supabase.realtime.setAuth().catch(() => undefined);
      if (current !== run) return;
      channel = supabase.channel(excellenceTopic(branchId), { config: { private: true } });
      channel.on("broadcast", { event: EXCELLENCE_EVENT }, () => task.signal(null)).subscribe((state) => {
        if (current !== run) return;
        if (state === "SUBSCRIBED") {
          setStatus("live");
          if (missed) task.signal(null);
          missed = false;
        } else {
          missed = true;
          setStatus("down");
        }
      });
    };
    const onVisible = () => {
      window.clearTimeout(hidden);
      if (document.visibilityState === "visible") {
        if (!channel) void join();
        return task.update();
      }
      hidden = window.setTimeout(() => { missed = true; leave(); setStatus("waiting"); }, HIDDEN_MS);
    };
    document.addEventListener("visibilitychange", onVisible);
    if (document.visibilityState === "visible") void join();
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.clearTimeout(hidden);
      leave();
      task.stop();
    };
  }, [branchId, router]);

  const rating = (value: number | null) => (value === null ? copy.notRated : fill(copy.ratingValue, { value: format.number(value) }));

  return (
    <>
      {/* No period, branch, or department selectors: the branch is the viewer's own, the periods are today and this month. */}
      <DashboardHeader title={copy.title} description={copy.description} messages={messages} showControls={false} showHeaderImage={false} />

      <p className="excellence-meta" role="status" aria-live="polite">
        {branchName ? <span className="status sm tone-brand no-dot">{fill(copy.branch, { branch: branchName })}</span> : null}
        <span className={`status sm ${live === "live" ? "tone-success" : "tone-neutral"}`}>{live === "offline" ? copy.reconnecting : copy.live}</span>
        <span className="excellence-updated">{fill(copy.updated, { time: format.time(new Date(updatedAt).toISOString()) })}</span>
      </p>

      <Card className="excellence-top" titleId="excellence-top-title" title={copy.topTitle} description={fill(copy.topDescription, { month: monthLabel })} aria-labelledby="excellence-top-title">{board.topMonthly.length === 0 ? (
          <p className="empty-state">{copy.topEmpty}</p>
        ) : (
          <ol className="excellence-leaders">
            {board.topMonthly.map((leader, index) => (
              <li key={leader.worker.id} className={`excellence-leader${index === 0 ? " is-first" : ""}`}>
                <div className="excellence-leader-head">
                  <Avatar className="avatar lg" url={leader.worker.avatarUrl} fallback={initials(leader.worker.name)} />
                  <div className="excellence-leader-name">
                    <strong>{leader.worker.name}</strong>
                    {leader.worker.id === viewerId ? <small>{copy.you}</small> : null}
                  </div>
                  <span className={`status sm no-dot ${index === 0 ? "tone-brand strong" : "tone-neutral"}`}>{fill(copy.rank, { rank: format.number(leader.rank) })}</span>
                </div>
                <dl className="excellence-leader-stats">
                  <div><dt>{copy.monthlyRating}</dt><dd>{rating(leader.rating)}</dd></div>
                  <div>
                    <dt>{copy.monthlyTasks}</dt>
                    <dd>{format.number(leader.completed)} <small>{fill(copy.approved, { count: format.number(leader.approved) })}</small></dd>
                  </div>
                </dl>
              </li>
            ))}
          </ol>
        )}</Card>

      <Card titleId="excellence-daily-title" title={copy.dailyTitle} description={fill(copy.dailyDescription, { date: dayLabel })} aria-labelledby="excellence-daily-title">{board.daily.length === 0 ? (
          <p className="empty-state">{copy.dailyEmpty}</p>
        ) : (
          <div className="table-scroll table-cards excellence-table">
            <table aria-label={copy.tableLabel} style={{ ["--table-min-width" as string]: "860px" }}>
              <thead>
                <tr>
                  <th scope="col">{copy.columns.rank}</th>
                  <th scope="col">{copy.columns.employee}</th>
                  <th scope="col">{copy.columns.tasks}</th>
                  <th scope="col">{copy.columns.rating}</th>
                  <th scope="col">{copy.columns.level}</th>
                  <th scope="col">{copy.columns.state}</th>
                </tr>
              </thead>
              <tbody>
                {board.daily.map((row) => (
                  <tr key={row.worker.id} className={row.worker.id === viewerId ? "is-viewer" : undefined} aria-current={row.worker.id === viewerId ? "true" : undefined}>
                    <td className="excellence-rank num" data-label={copy.columns.rank}>
                      <span className={`excellence-rank-badge${row.rank === 1 ? " is-first" : ""}`}>{row.rank === null ? copy.noRank : format.number(row.rank)}</span>
                    </td>
                    <td className="excellence-employee" data-label={copy.columns.employee}>
                      <span className="excellence-person">
                        <Avatar className="avatar sm" url={row.worker.avatarUrl} fallback={initials(row.worker.name)} />
                        <span className="cell-primary"><strong>{row.worker.name}</strong>{row.worker.id === viewerId ? <small>{copy.you}</small> : null}</span>
                      </span>
                    </td>
                    <td className="num" data-label={copy.columns.tasks}>{format.number(row.completed)}</td>
                    <td className={row.rating === null ? "cell-muted" : "num"} data-label={copy.columns.rating}>{rating(row.rating)}</td>
                    <td data-label={copy.columns.level}><span className={`status sm ${LEVEL_TONE[row.level]}`}>{copy.levels[row.level]}</span></td>
                    <td data-label={copy.columns.state}><span className={`status sm no-dot ${STATE_TONE[row.state]}`}>{copy.states[row.state]}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}</Card>
    </>
  );
}
