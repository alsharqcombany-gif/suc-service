import { useSyncExternalStore } from "react";
import type { CurrentUser } from "@/features/auth/session";
import { partSteps, resumeStep, tourIsDue, type TourPart } from "@/features/tour/model";
import { TOUR_STARTED_COOKIE, isTourRole, type RoleTourStep, type TourRole } from "@/features/tour/steps";
import type { Locale } from "@/i18n/config";
import { loadTourMessages, type TourMessages } from "@/i18n/messages/tour";
import type { Messages } from "@/i18n/types";

/**
 * The tour in this tab. Every page renders its own frame, so where the tour is lives here, outside React: pages come
 * and go under it (`TourSession`), and one host in the locale layout shows it (`TourHost`).
 */

/** The page on screen, for an account that has a tour. */
export type TourPage = Readonly<{ userId: string; name: string | null; role: TourRole; part: TourPart; tour: CurrentUser["tour"]; locale: Locale; messages: Messages; words?: TourMessages }>;

export type TourRun = Readonly<{
  userId: string;
  role: TourRole;
  part: TourPart;
  /** `first`: the tour of a first-time account, until it is finished or skipped; `replay`: opened again from the account menu. */
  mode: "first" | "replay";
  steps: readonly RoleTourStep[];
  index: number;
  /** 1 forwards, -1 backwards: which way a step that has nothing to show is passed over. */
  direction: 1 | -1;
}>;

export type TourSnapshot = Readonly<{ page: TourPage | null; run: TourRun | null; /** The texts could not be loaded: the pages stay usable. */ failed: boolean; /** The tour is on screen, so the page needs no cover of its own. */ open: boolean }>;

const EMPTY: TourSnapshot = { page: null, run: null, failed: false, open: false };
let snapshot: TourSnapshot = EMPTY;
const listeners = new Set<() => void>();

function set(next: Partial<TourSnapshot>) {
  snapshot = { ...snapshot, ...next };
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const useTour = (): TourSnapshot => useSyncExternalStore(subscribe, () => snapshot, () => EMPTY);

/** Must match the drawer breakpoint of the shell (`app-shell.tsx`). */
const DRAWER_QUERY = "(max-width: 1023px)";
export const isDrawerLayout = () => window.matchMedia(DRAWER_QUERY).matches;

/* What this device knows: at once and without a connection. The server's copy follows a moment later. */
const localKey = (userId: string) => `suc-tour:${userId}`;
const replayKey = (userId: string) => `suc-tour-replay:${userId}`;

function read(storage: () => Storage, key: string): string | null {
  try { return storage().getItem(key); } catch { return null; }
}
function write(storage: () => Storage, key: string, value: string | null) {
  try { if (value === null) storage().removeItem(key); else storage().setItem(key, value); } catch { /* Storage is full or closed: the server's copy is enough. */ }
}
const device = () => window.localStorage;
const tab = () => window.sessionStorage;
/** In place of a step: the end was reached here. */
const DONE = "done!";

const STARTED_MAX_AGE = 60 * 60 * 24 * 30;
const SAVE_AFTER_MS = 700;
const RETRY_MS = 4_000;
let timer: number | undefined;

/** Sends the last known place; tried again until it is stored, as the person may be on a weak network. */
function report(userId: string, body: Readonly<{ step: string; done: boolean }>, delay: number) {
  window.clearTimeout(timer);
  timer = window.setTimeout(async () => {
    const mine = timer;
    const response = await fetch("/api/account/tour", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), credentials: "same-origin", keepalive: true }).catch(() => null);
    // 4xx: signed out, or busy with a task. The next step, or the next visit, sends it again.
    if ((!response || response.status >= 500) && mine === timer) report(userId, body, RETRY_MS);
  }, delay);
}

/** For the server, which draws the first screen (`TourOpening`): whether this person is past it. */
function rememberStarted(userId: string, started: boolean) {
  document.cookie = `${TOUR_STARTED_COOKIE}=${started ? userId : ""}; path=/; max-age=${STARTED_MAX_AGE}; samesite=lax${window.location.protocol === "https:" ? "; secure" : ""}`;
}

function keep(run: TourRun) {
  const step = run.steps[run.index].id;
  if (run.mode === "replay") return write(tab, replayKey(run.userId), step);
  write(device, localKey(run.userId), step);
  if (run.part === "profile") rememberStarted(run.userId, run.index > 0);
  // The server is told only once the details are saved (`saveTourProgress`).
  if (run.part === "app") report(run.userId, { step, done: false }, SAVE_AFTER_MS);
}

function open(page: TourPage, mode: TourRun["mode"], ...known: readonly (string | null | undefined)[]): TourRun {
  const steps = partSteps(page.role, page.part, isDrawerLayout());
  return { userId: page.userId, role: page.role, part: page.part, mode, steps, index: steps.indexOf(resumeStep(steps, ...known)), direction: 1 };
}

/** A page came on screen. Continues what is running, or opens the tour when it is due. */
export function enterTourPage(page: TourPage) {
  const { run } = snapshot;
  if (run?.userId === page.userId && run.part === page.part) return set({ page });
  let next: TourRun | null = null;
  const replayed = page.part === "app" ? read(tab, replayKey(page.userId)) : null;
  const local = read(device, localKey(page.userId));
  if (tourIsDue(page.tour, page.part === "app")) {
    // Finished or skipped here, but the server was not told yet.
    if (local === DONE) report(page.userId, { step: partSteps(page.role, "app", true)[0].id, done: true }, 0);
    else next = open(page, "first", page.tour?.step, local);
  }
  if (!next && replayed) next = open(page, "replay", replayed);
  // Side by side with the view, not after it; the view asks again if this fails.
  if (next && !page.words) void loadTourMessages(page.locale).catch(() => undefined);
  set({ page, run: next });
  if (next) keep(next);
}

export function leaveTourPage(page: TourPage) {
  if (snapshot.page === page) set({ page: null });
}

export function goToTourStep(index: number, direction?: 1 | -1) {
  const { run } = snapshot;
  if (!run || index < 0 || index === run.index) return;
  if (index >= run.steps.length) return finishTour();
  const next: TourRun = { ...run, index, direction: direction ?? (index > run.index ? 1 : -1) };
  set({ run: next });
  keep(next);
}

/** The last step was confirmed, or a replay was closed. The first-time form has no end of its own: saving it opens the rest. */
export function finishTour() {
  const { run } = snapshot;
  if (!run || run.part === "profile") return;
  write(tab, replayKey(run.userId), null);
  if (run.mode === "first") {
    write(device, localKey(run.userId), DONE);
    report(run.userId, { step: run.steps[run.index].id, done: true }, 0);
  }
  set({ run: null });
}

/**
 * "Skip" (user request 2026-12-30): the whole tour is over, for good, at any step. On the details form the server is told
 * only once the details are saved (`enterTourPage`); the form itself still has to be filled in.
 */
export function skipTour() {
  const { run } = snapshot;
  if (run?.part !== "profile") return finishTour();
  write(device, localKey(run.userId), DONE);
  rememberStarted(run.userId, true);
  set({ run: null });
}

/** "Show me how to use the app" in the account menu. */
export function replayTour(user: Pick<CurrentUser, "id" | "role">) {
  const { page, run } = snapshot;
  if (run || !page || page.userId !== user.id || !isTourRole(user.role)) return;
  const next = open(page, "replay");
  set({ run: next, failed: false });
  keep(next);
}

/** The tour could not be shown: nobody is kept out of their work because of it. */
export function giveUpTour() {
  set({ failed: true });
}

export function setTourOpen(open: boolean) {
  if (snapshot.open !== open) set({ open });
}

