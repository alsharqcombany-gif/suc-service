import { tourSteps, type RoleTourStep, type TourRole, type TourStepId } from "./steps";

/**
 * How far an account is in its first-use tour, held by the server in `app_metadata.tour`: absent for accounts that were
 * there before the tour existed (it never starts by itself for them), `active` from the first screen until the last
 * step, `done` for good. It decides only what is shown, never what is allowed.
 */
export type TourState = Readonly<{ status: "active" | "done"; step: string | null }>;

export function readTourState(appMetadata: unknown): TourState | null {
  if (!appMetadata || typeof appMetadata !== "object") return null;
  const value = (appMetadata as Record<string, unknown>).tour;
  if (!value || typeof value !== "object") return null;
  const { status, step } = value as Record<string, unknown>;
  if (status !== "active" && status !== "done") return null;
  return { status, step: typeof step === "string" ? step : null };
}

/** Whether the tour opens by itself: a first-time account (no details yet), or one that has not reached the end. */
export function tourIsDue(state: TourState | null, hasProfile: boolean): boolean {
  return state ? state.status === "active" : !hasProfile;
}

/** The first-time form and the rest of the tour never mix: one is over before the other opens. */
export type TourPart = "profile" | "app";
const partOf = (step: RoleTourStep): TourPart => (step.page === null ? "profile" : "app");

/** The steps of one part of a role's tour, without those this screen has no use for. */
export function partSteps(role: TourRole, part: TourPart, drawer: boolean): readonly RoleTourStep[] {
  return tourSteps(role).filter((step) => partOf(step) === part && (drawer || !step.drawerOnly));
}

/**
 * The step to open: the furthest of the known ones (this device may be ahead of the server, or the server of this
 * device), else the first. A step that no longer exists, or belongs to the other part, counts as none.
 */
export function resumeStep(steps: readonly RoleTourStep[], ...known: readonly (string | null | undefined)[]): RoleTourStep {
  return steps[Math.max(0, ...known.map((id) => steps.findIndex((step) => step.id === id)))];
}

export function isTourStepId(role: TourRole, value: unknown): value is TourStepId {
  return tourSteps(role).some((step) => step.id === value);
}

/** The lit control is the link to the page the tour opens next: pressing it goes on, as "Next" does (user report 2026-12-30). */
export function opensNextPage(step: RoleTourStep, next: RoleTourStep | undefined): boolean {
  const link = /\[href="([^"]+)"\]$/.exec(step.target ?? "")?.[1];
  return link !== undefined && next?.page === link && step.page !== link;
}

/** What a report from the page changes; null: nothing (finished already, or an account the tour was never opened for). */
export function nextTourState(current: TourState | null, report: Readonly<{ step: string; done: boolean }>): TourState | null {
  if (current?.status !== "active") return null;
  if (report.done) return { status: "done", step: null };
  return current.step === report.step ? null : { status: "active", step: report.step };
}

/** Words between braces name one of the app's own labels (`{monitor.work.startTask}`), so the tour always says what the button says. */
export type TourTextPart = Readonly<{ text: string; label: boolean }>;

export function tourTextParts(text: string, messages: unknown): readonly TourTextPart[] {
  return text.split(/\{([\w.-]+)\}/).map((part, index) => (index % 2 ? { text: labelAt(messages, part) ?? part, label: true } : { text: part, label: false })).filter((part) => part.text);
}

/** One sentence a line: easier to follow for people who read slowly. Labels are still in braces here, so theirs do not split. */
export const tourSentences = (text: string): readonly string[] => text.split(/(?<=[.?!؟۔।])\s+/).filter(Boolean);

export function labelAt(messages: unknown, path: string): string | null {
  const value = path.split(".").reduce<unknown>((node, key) => (node && typeof node === "object" ? (node as Record<string, unknown>)[key] : undefined), messages);
  return typeof value === "string" ? value : null;
}
