import type { LiveSignal } from "./model";

/**
 * When to read again: the one scheduler behind every live or timed refresh.
 *
 * - A change that concerns the reader runs it almost at once. Changes that come
 *   together, or while it runs, are handled by one more run.
 * - Without a live connection it runs every `baseMs`; with one, every `liveMs`
 *   only, for what no signal announces (a deadline passing) and as a safety net.
 * - A hidden page does nothing, and catches up when it is shown.
 * - A change announced to many readers is spread over a moment, so they do not
 *   all ask the server at the same instant.
 *
 * Plain logic with the clock passed in, so it can be tested and simulated.
 */

/** live: every channel joined. down: timers take over. waiting: joining, for a few seconds at most, or page hidden. */
export type LiveState = "live" | "down" | "waiting";

export interface LiveEnv {
  now(): number;
  setTimeout(run: () => void, ms: number): unknown;
  clearTimeout(timer: unknown): void;
  random(): number;
  visible(): boolean;
  state(): LiveState;
}

/** Answer of a `run` that did not read, because something is being filled in: asked again shortly. */
export const NOT_NOW = Symbol("not now");

export type LiveTaskOptions = Readonly<{
  /** Whether this change concerns the reader. */
  wants: (signal: LiveSignal) => boolean;
  /** `signals`: what changed; null: read everything (timer, or changes may have been missed). */
  run: (signals: readonly LiveSignal[] | null) => void | Promise<unknown>;
  /** Shortest time between two runs. */
  minGapMs: number;
  /** The same when every waiting change was announced to many readers. Default `minGapMs`. */
  wideGapMs?: number;
  /** Timer without / with a live connection. null: no timer. */
  baseMs: number | null;
  liveMs: number | null;
  /** Checked before running (nothing is being filled in); false: asked again shortly. */
  ready?: () => boolean;
  /** When the data was read by something else, if later than the last run. */
  freshAt?: () => number;
}>;

export const SETTLE_MS = 50;
export const WIDE_SPREAD_MS = 1_000;
const RETRY_MS = 1_500;
/** Beyond this many different changes, everything is read. */
const MANY = 25;

export class LiveTask {
  private pending: LiveSignal[] | null = [];
  private pendingAt: number | null = null;
  private timer: unknown;
  private running = false;
  private stopped = false;
  private retryAt = 0;
  private lastRunAt: number;

  /** `lastReadAt`: when the data shown was read (now, for a page just rendered); null: not yet, so it runs at once. */
  constructor(private readonly env: LiveEnv, private readonly options: LiveTaskOptions, lastReadAt: number | null) {
    this.lastRunAt = lastReadAt ?? Number.NEGATIVE_INFINITY;
    if (lastReadAt === null) this.request(null, 0);
  }

  /** A change was announced; null: some may have been missed. */
  signal(signal: LiveSignal | null) {
    if (this.stopped || (signal && !this.options.wants(signal))) return;
    this.request(signal, SETTLE_MS + (signal && !signal.wide ? 0 : this.env.random() * WIDE_SPREAD_MS));
  }

  /** The connection state or the page's visibility changed. */
  update() {
    this.plan();
  }

  stop() {
    this.stopped = true;
    this.env.clearTimeout(this.timer);
  }

  private request(signal: LiveSignal | null, delay: number) {
    if (signal === null || (this.pending && this.pending.length >= MANY)) this.pending = null;
    else this.pending?.push(signal);
    const at = this.env.now() + delay;
    this.pendingAt = this.pendingAt === null ? at : Math.min(this.pendingAt, at);
    this.plan();
  }

  private readAt(): number {
    return Math.max(this.lastRunAt, this.options.freshAt?.() ?? Number.NEGATIVE_INFINITY);
  }

  private pollAt(): number {
    const state = this.env.state();
    const interval = state === "live" ? this.options.liveMs : state === "down" ? this.options.baseMs : null;
    return interval === null ? Number.POSITIVE_INFINITY : this.readAt() + interval;
  }

  private changeAt(): number {
    if (this.pendingAt === null) return Number.POSITIVE_INFINITY;
    const wide = this.pending !== null && this.pending.every((signal) => signal.wide);
    return Math.max(this.pendingAt, this.lastRunAt + (wide ? this.options.wideGapMs ?? this.options.minGapMs : this.options.minGapMs));
  }

  private plan() {
    this.env.clearTimeout(this.timer);
    this.timer = undefined;
    if (this.stopped || this.running || !this.env.visible()) return;
    const at = Math.max(Math.min(this.changeAt(), this.pollAt()), this.retryAt);
    if (at === Number.POSITIVE_INFINITY) return;
    this.timer = this.env.setTimeout(() => this.fire(), Math.max(0, at - this.env.now()));
  }

  private fire() {
    this.timer = undefined;
    if (this.stopped || this.running || !this.env.visible()) return;
    const now = this.env.now();
    const poll = this.pollAt() <= now;
    if (!poll && this.changeAt() > now) return this.plan();
    if (this.options.ready && !this.options.ready()) {
      this.retryAt = now + RETRY_MS;
      return this.plan();
    }
    const signals = poll || this.pending === null ? null : this.pending;
    this.pending = [];
    this.pendingAt = null;
    this.running = true;
    const lastRunAt = this.lastRunAt;
    this.lastRunAt = now;
    void Promise.resolve().then(() => this.options.run(signals)).catch(() => undefined).then((answer) => {
      this.running = false;
      if (answer === NOT_NOW) {
        this.lastRunAt = lastRunAt;
        this.pending = signals === null || this.pending === null ? null : [...signals, ...this.pending];
        this.pendingAt = now;
        this.retryAt = this.env.now() + RETRY_MS;
      }
      this.plan();
    });
  }
}
