"use client";

import { useEffect } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { LIVE_EVENT, liveTopics, parseLiveSignal, SeenSignals, type LiveArea, type LiveSignal } from "@/features/live/model";
import type { LiveState } from "@/features/live/task";
import { checkConnection } from "@/features/offline/client/connection";
import type { SystemRoleKey } from "@/lib/roles";
import { createSupabaseBrowserClient } from "@/lib/supabase/client";

/**
 * The tab's one live connection (user request 2026-12-21), kept by the app
 * shell and shared by every reader through `onLive`.
 *
 * - Only a page being looked at is connected: after `HIDDEN_MS` in the
 *   background it disconnects, so other tabs cost nothing.
 * - Every (re)connection first asks what was missed (`live_missed`, one query)
 *   and hands on just that; when it cannot be told, everything is read again.
 * - While it cannot connect, the state is `down` and the timers of `LiveTask`
 *   take over. It keeps trying, more and more slowly, never all tabs at once.
 */

/** Each page renders its own shell: the connection outlives the moment between two pages. */
const RELEASE_MS = 5_000;
const HIDDEN_MS = 60_000;
/** Joining may take this long before the timers take over. */
const JOIN_WAIT_MS = 4_000;
const RETRY_MS = 2_000;
const RETRY_MAX_MS = 60_000;
/** A dead socket is noticed at the next heartbeats, so changes since well before the drop are asked for. */
const DROP_MARGIN_MS = 60_000;
const MARGIN_MS = 5_000;

// ── Bus ─────────────────────────────────────────────────────────────────────
export type LiveListener = Readonly<{ signal: (signal: LiveSignal | null) => void; update: () => void }>;

const listeners = new Set<LiveListener>();
let state: LiveState = "waiting";
const lastChange = new Map<LiveArea, number>();
/** Nothing is known of changes before this page was opened: counts kept from earlier are read again once. */
let lastUnknown = typeof performance === "undefined" ? 0 : performance.timeOrigin;

export const liveState = (): LiveState => state;

export function onLive(listener: LiveListener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** When something in one of `areas` last changed, as far as this tab was told (0: never). */
export function lastChangeAt(areas: readonly LiveArea[]): number {
  return Math.max(lastUnknown, ...areas.map((area) => lastChange.get(area) ?? 0));
}

function setState(next: LiveState) {
  if (state === next) return;
  state = next;
  // Often the first sign that the connection is gone: asked once, not again for each attempt to join.
  if (next === "down") void checkConnection();
  for (const listener of [...listeners]) listener.update();
}

function announce(signal: LiveSignal | null) {
  if (signal) lastChange.set(signal.area, Date.now());
  else lastUnknown = Date.now();
  for (const listener of [...listeners]) listener.signal(signal);
}

// ── Connection ──────────────────────────────────────────────────────────────
type Client = ReturnType<typeof createSupabaseBrowserClient>;

class LiveConnection {
  users = 0;
  release: number | undefined;
  private channels: RealtimeChannel[] = [];
  private readonly seen = new SeenSignals();
  private attempt = 0;
  /** Changes since then may have been missed. The page's data was read after its address was opened. */
  private goodUntil = performance.timeOrigin;
  private retry: number | undefined;
  private joinWait: number | undefined;
  private hiddenTimer: number | undefined;
  /** Raised with every (re)start, so answers of an earlier one are ignored. */
  private run = 0;
  private closed = false;

  constructor(readonly key: string, private readonly topics: readonly string[], private readonly client: Client, private renew = false) {
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("online", this.onOnline);
    if (document.visibilityState === "visible") this.open();
    else setState("waiting");
  }

  close() {
    this.closed = true;
    this.leave();
    window.clearTimeout(this.hiddenTimer);
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("online", this.onOnline);
    setState("waiting");
  }

  private readonly onVisibility = () => {
    window.clearTimeout(this.hiddenTimer);
    if (document.visibilityState === "visible") {
      if (this.channels.length === 0) {
        this.attempt = 0;
        this.open();
      }
      for (const listener of [...listeners]) listener.update();
      return;
    }
    this.hiddenTimer = window.setTimeout(() => {
      if (state === "live") this.goodUntil = Date.now() - MARGIN_MS;
      this.leave();
      setState("waiting");
    }, HIDDEN_MS);
  };

  private readonly onOnline = () => {
    if (state === "live" || document.visibilityState !== "visible") return;
    this.attempt = 0;
    this.leave();
    this.open();
  };

  private leave() {
    this.run += 1;
    window.clearTimeout(this.retry);
    window.clearTimeout(this.joinWait);
    const channels = this.channels;
    this.channels = [];
    for (const channel of channels) void this.client.removeChannel(channel);
  }

  private open() {
    const run = ++this.run;
    if (state === "live") setState("waiting");
    window.clearTimeout(this.retry);
    window.clearTimeout(this.joinWait);
    this.joinWait = window.setTimeout(() => { if (run === this.run && state === "waiting") setState("down"); }, JOIN_WAIT_MS);
    void (async () => {
      if (this.renew) {
        this.renew = false;
        await this.client.auth.refreshSession().catch(() => undefined);
      }
      if (this.closed || run !== this.run) return;
      await this.client.realtime.setAuth().catch(() => undefined);
      if (this.closed || run !== this.run) return;
      let waiting = this.topics.length;
      this.channels = this.topics.map((topic) => this.client.channel(topic, { config: { private: true } }));
      this.channels.forEach((channel, index) => {
        let joined = false;
        channel
          .on("broadcast", { event: LIVE_EVENT }, (message) => this.receive(this.topics[index], message.payload))
          .subscribe((status) => {
            if (this.closed || run !== this.run) return;
            if (status !== "SUBSCRIBED") return this.failed();
            if (joined) return;
            joined = true;
            waiting -= 1;
            if (waiting === 0) void this.joinedAll(run);
          });
      });
    })();
  }

  private receive(topic: string, payload: unknown) {
    const signal = parseLiveSignal(topic, payload);
    if (signal && this.seen.isNew(signal)) announce(signal);
  }

  private async joinedAll(run: number) {
    const missed = await this.missed(Date.now() - this.goodUntil);
    if (this.closed || run !== this.run) return;
    window.clearTimeout(this.joinWait);
    this.attempt = 0;
    setState("live");
    if (missed) for (const { topic, payload } of missed) this.receive(topic, payload);
    else announce(null);
  }

  /** The changes of the last `ago` ms, or null when that cannot be told. */
  private async missed(ago: number): Promise<readonly { topic: string; payload: unknown }[] | null> {
    try {
      const { data, error } = await this.client.rpc("live_missed", { p_ago_ms: Math.max(0, Math.ceil(ago)) }).abortSignal(AbortSignal.timeout(8_000));
      return !error && Array.isArray(data) ? data : null;
    } catch {
      return null;
    }
  }

  /** Refused, timed out or dropped (also an expired session's token): join again with a fresh one. */
  private failed() {
    if (state === "live") this.goodUntil = Date.now() - DROP_MARGIN_MS;
    this.leave();
    setState("down");
    if (document.visibilityState !== "visible") return;
    const wait = Math.min(RETRY_MS * 2 ** this.attempt, RETRY_MAX_MS);
    this.attempt += 1;
    this.retry = window.setTimeout(() => this.open(), wait * (0.5 + Math.random()));
  }
}

let connection: LiveConnection | null = null;

/** Keeps the signed-in account's live connection while a page is shown. Closed on sign-out and account change. */
export function useLiveConnection(user: Readonly<{ id: string; role: SystemRoleKey | null; branchId: string | null; viewed: boolean }>) {
  const key = liveTopics(user).join(" ");
  useEffect(() => {
    if (!key) return;
    // The same person moved to another branch: only a new token may listen to that branch's channel.
    const moved = connection !== null && connection.key !== key && connection.key.split(" ")[0] === key.split(" ")[0];
    if (connection && connection.key !== key) {
      window.clearTimeout(connection.release);
      connection.close();
      connection = null;
    }
    if (!connection) {
      try {
        connection = new LiveConnection(key, key.split(" "), createSupabaseBrowserClient(), moved);
      } catch {
        // Missing public config in this build: the timers carry on.
        setState("down");
        return;
      }
    }
    const current = connection;
    window.clearTimeout(current.release);
    current.users += 1;
    return () => {
      current.users -= 1;
      if (current.users > 0) return;
      current.release = window.setTimeout(() => {
        if (current.users > 0) return;
        current.close();
        if (connection === current) connection = null;
      }, RELEASE_MS);
    };
  }, [key]);
}

/** Ends the live connection now (signed out). */
export function closeLiveConnection() {
  if (!connection) return;
  connection.close();
  connection = null;
}
