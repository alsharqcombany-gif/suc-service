"use client";

import { useServerView } from "@/components/offline/server-link";
import { browserLiveEnv } from "@/components/layout/live-updates";
import { pageReadAt, refreshPage } from "@/components/layout/page-refresh";
import { LiveTask, type LiveState } from "@/features/live/task";
import { Avatar } from "@/components/people/avatar";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { LoadMoreButton, REGISTER_PAGE_SIZE, useLoadMore } from "@/components/layout/load-more";
import type { BranchOption } from "@/data/branch-directory";
import { useRouter } from "@/components/offline/router";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { fill, formatters } from "@/components/fleet/format";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { EXCELLENCE_EVENT, RATING_MAX, excellenceTopic, type CompletionState, type DailyLevel, type ExcellenceBoard as Board } from "@/features/excellence/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";
import { Card } from "@/components/layout/card";
import { useContentText } from "@/components/i18n/content-text";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  /** null: every branch together (Admin). */
  branchId: string | null;
  /** Admin: the branches to choose from. The page then refreshes with the Admin's own change signals. */
  branches?: readonly BranchOption[];
  branchName: string | null;
  viewerId: string;
  board: Board;
  /** When the server built this board (epoch ms). */
  updatedAt: number;
  /** Current Riyadh month and day, already formatted. */
  monthLabel: string;
  dayLabel: string;
  /** Admin: the page's tabs, under its header. */
  tabs?: ReactNode;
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
  unrated: "tone-neutral",
  noActivity: "tone-neutral",
};
const STATE_TONE: Record<CompletionState, string> = {
  inProgress: "tone-info",
  awaitingReview: "tone-warning",
  reviewed: "tone-success",
  completed: "tone-success",
  rejected: "tone-danger",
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
export function ExcellenceBoard({ locale, messages, branchId, branches, branchName, viewerId, board, updatedAt, monthLabel, dayLabel, tabs }: Props) {
  const tx = useContentText();
  const copy = messages.excellence.board;
  const router = useRouter();
  const format = formatters(locale);
  const [live, setLive] = useState<"connecting" | "live" | "offline">("connecting");
  const [choosing, startChoosing] = useTransition();
  const ownBranch = branches ? null : branchId;

  // The branch's own channel, joined only while the page is looked at. Reads are spread over a moment
  // (every Worker of the branch hears the same change) and kept apart; the timer covers a lost connection.
  useEffect(() => {
    if (!ownBranch) return;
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
      channel = supabase.channel(excellenceTopic(ownBranch), { config: { private: true } });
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
  }, [ownBranch, router]);

  const openView = useServerView();
  const rating = (value: number | null) => (value === null ? copy.notRated : fill(copy.ratingValue, { value: format.number(value) }));

  // Every branch can be hundreds of employees: shown in batches like the other registers.
  const list = useLoadMore(board.daily, branches ? REGISTER_PAGE_SIZE : Number.POSITIVE_INFINITY, branchId);
  const active = list.visible.filter((row) => row.rank !== null);
  const idle = list.visible.filter((row) => row.rank === null);
  const idleTotal = board.daily.filter((row) => row.rank === null).length;

  const toolbar = (
    <div className="excellence-toolbar" role="status" aria-live="polite" aria-label={copy.toolbarLabel}>
      {branches ? (
        <select className="input excellence-branch" aria-label={copy.chooseBranch} value={branchId ?? ""} disabled={choosing} aria-busy={choosing || undefined}
          onChange={(event) => { const next = event.currentTarget.value; const href = next ? `/excellence?branch=${next}` : "/excellence"; openView(href, () => startChoosing(() => router.push(href, { scroll: false }))); }}>
          <option value="">{copy.allBranches}</option>
          {branches.map((branch) => <option key={branch.id} value={branch.id}>{tx(branch.name)}</option>)}
        </select>
      ) : branchName ? <span className="status sm tone-brand no-dot">{fill(copy.branch, { branch: tx(branchName) })}</span> : null}
      {branches ? null : <span className={`status sm ${live === "live" ? "tone-success" : "tone-neutral"}`}>{live === "offline" ? copy.reconnecting : copy.live}</span>}
      <span className="status sm tone-neutral no-dot excellence-updated">{fill(copy.updated, { time: format.time(new Date(updatedAt).toISOString()) })}</span>
    </div>
  );

  const score = (value: number) => (
    <span className="excellence-score"><b>{format.number(value)}</b><small>/ {format.number(RATING_MAX)}</small><span className="sr-only">{rating(value)}</span></span>
  );

  // One ranking line (user reference 2026-12-22): rank, employee with today's rating, level and state, then today's tasks at the end.
  const row = (item: Board["daily"][number]) => {
    const viewer = item.worker.id === viewerId;
    const classes = ["excellence-row", item.rank === null ? "is-idle" : "", viewer ? "is-viewer" : ""].filter(Boolean).join(" ");
    return (
      <li key={item.worker.id} className={classes} aria-current={viewer ? "true" : undefined}>
        <span className="excellence-rank-badge" data-rank={item.rank !== null && item.rank <= 3 ? item.rank : undefined} aria-label={item.rank === null ? undefined : fill(copy.rank, { rank: format.number(item.rank) })}>{item.rank === null ? copy.noRank : format.number(item.rank)}</span>
        <Avatar className="avatar sm" url={item.worker.avatarUrl} fallback={initials(item.worker.name)} />
        <div className="excellence-row-main">
          <strong>{item.worker.name}{viewer ? <small>{copy.you}</small> : null}</strong>
          <span className="excellence-row-meta">
            {item.worker.branchName ? <span>{fill(copy.branch, { branch: tx(item.worker.branchName) })}</span> : null}
            <span className={item.rating === null ? "is-muted" : undefined}>{copy.columns.rating}: {item.rating === null ? copy.notRated : score(item.rating)}</span>
            {/* "No activity" only for who did nothing: not beside a task in progress or rejected work. */}
            {item.level === "noActivity" && item.state !== "notStarted" ? null : <span className={`status sm ${LEVEL_TONE[item.level]}`}>{copy.levels[item.level]}</span>}
            <span className={`status sm no-dot ${STATE_TONE[item.state]}`}>{copy.states[item.state]}</span>
          </span>
        </div>
        <span className="excellence-row-value"><b>{format.number(item.completed)}</b><small>{copy.todayUnit}</small></span>
      </li>
    );
  };

  return (
    <>
      {/* A Worker has no selectors: the branch is their own; the Admin chooses the branch; the periods are today and this month. */}
      <DashboardHeader title={copy.title} description={copy.description} messages={messages} showControls={false} showHeaderImage={false} action={toolbar} />
      {tabs}

      {/* Podium (user request 2026-12-22): its own section with no card around it; the leader raised in the middle. */}
      <section className="excellence-top" aria-labelledby="excellence-top-title">
        <header className="excellence-top-head">
          <h2 id="excellence-top-title">{copy.topTitle}</h2>
          <p>{fill(copy.topDescription, { month: monthLabel })}</p>
        </header>
        {board.topMonthly.length === 0 ? (
          <p className="empty-state">{branches && !branchId ? copy.topEmptyAll : copy.topEmpty}</p>
        ) : (
          // The leader stands raised in the middle, second and third beside; equal firsts stand side by side as equals.
          <ol className={`excellence-leaders${board.topMonthly.filter((leader) => leader.rank === 1).length > 1 ? " is-tied" : board.topMonthly.length === 2 ? " is-pair" : ""}`}>
            {board.topMonthly.map((leader, index) => (
              <li key={leader.worker.id} className={`excellence-leader${leader.rank === 1 ? " is-top" : ""}${leader.worker.id === viewerId ? " is-viewer" : ""}`} data-place={index + 1}>
                <span className="excellence-medal" aria-hidden="true">{format.number(leader.rank)}</span>
                <span className="excellence-leader-place">{fill(copy.rank, { rank: format.number(leader.rank) })}</span>
                <Avatar className="avatar lg" url={leader.worker.avatarUrl} fallback={initials(leader.worker.name)} />
                <strong className="excellence-leader-name">{leader.worker.name}{leader.worker.id === viewerId ? <small>{copy.you}</small> : null}</strong>
                {leader.worker.branchName ? <span className="excellence-leader-branch">{fill(copy.branch, { branch: tx(leader.worker.branchName) })}</span> : null}
                <span className="excellence-leader-count"><b>{format.number(leader.approved)}</b> {copy.approvedUnit}</span>
              </li>
            ))}
          </ol>
        )}
      </section>

      <Card kind="page" className="excellence-daily" titleId="excellence-daily-title" title={copy.dailyTitle} description={fill(copy.dailyDescription, { date: dayLabel })} aria-labelledby="excellence-daily-title">
        <div className="excellence-daily-body">
          {board.daily.length === 0 ? (
            <p className="empty-state">{branches ? copy.dailyEmptyAdmin : copy.dailyEmpty}</p>
          ) : (
            <>
              {active.length > 0 ? <ol className="excellence-rows" aria-label={branches && !branchId ? copy.dailyTitle : copy.tableLabel}>{active.map(row)}</ol> : null}
              {idle.length > 0 ? (
                <>
                  <p className="excellence-group" id="excellence-idle-title">{copy.idleGroup} <small>{format.number(idleTotal)}</small></p>
                  <ul className="excellence-rows" aria-labelledby="excellence-idle-title">{idle.map(row)}</ul>
                </>
              ) : null}
              {list.hasMore ? <LoadMoreButton messages={messages} onClick={list.more} shown={format.number(list.visible.length)} total={format.number(list.total)} /> : null}
            </>
          )}
        </div>
      </Card>
    </>
  );
}
