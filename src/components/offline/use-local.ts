"use client";

import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { useRouter } from "@/components/offline/router";
import type { AssignedTask } from "@/features/assignments/model";
import { useFieldAccess } from "@/components/supervisor/field-tracking";
import type { NewOp } from "@/features/offline/client/db";
import { endOwnTrip, startOwnTrip, type MyTripActionResult } from "@/features/trips/actions";
import { startTripWithVoice } from "@/features/trips/start-with-voice";
import type { MyTrip } from "@/features/trips/model";
import { getOfflineState, noteActiveTrip, type SaveOptions } from "@/features/offline/client/engine";
import { fileUrl, fileUrlsVersion, showFiles, subscribeFileUrls } from "@/features/offline/client/file-urls";
import type { OfflineOp, OpKind } from "@/features/offline/model";
import type { CardSummary } from "@/features/maintenance/model";
import type { CardDetail, CenterOption } from "@/features/maintenance/server";
import { cardBase, newCards, overlayCard, overlayCardSummary, type LocalCard, type NewCard } from "@/features/offline/overlay-cards";
import { overlayItems, type LocalItem } from "@/features/offline/overlay-stock";
import type { InventoryItem } from "@/features/inventory/model";
import { overlayAssignments, overlayReport, overlayReports, overlayTaken, overlayTrips, shownOps, type LocalReport, type TripsShown } from "@/features/offline/overlay";
import { takenPlates, type TakenTask, type WorkReport } from "@/features/work/model";
import { useOffline } from "./offline-provider";

type TripFailure = Extract<MyTripActionResult, { ok: false }>;
export type TripChanged = Readonly<{ ok: true; saved: boolean }> | (TripFailure & Readonly<{ message?: string }>);

/** Starts the person's own trip; on the device when there is no connection. `view`: what the pages show of it until the server has it. `voice`: the recorded reason. */
export function useStartTrip(): (input: Readonly<Record<string, unknown>>, view: Partial<Pick<MyTrip, "plate" | "vehicleId" | "destination" | "cardNumber">>, voice?: Blob | null) => Promise<TripChanged> {
  const record = useRecord();
  return useCallback(async (input, view, voice = null) => {
    if (!record) {
      const result = await (voice ? startTripWithVoice(input, voice) : startOwnTrip(input)).catch((): MyTripActionResult => ({ ok: false, error: "failed" }));
      return result.ok ? { ok: true, saved: false } : result;
    }
    const sent = await record([{ kind: "trip.start", entityId: crypto.randomUUID(), payload: { ...input }, files: voice ? [{ field: "voice", blob: voice, name: "voice" }] : [], view, label: [view.plate, view.destination].filter(Boolean).join(" → ") || null }], { draft: "trip.start" });
    if (sent.ok) return { ok: true, saved: sent.saved };
    return { ok: false, error: sent.error as TripFailure["error"], message: sent.message, ...(typeof sent.details?.lastOdometerKm === "number" ? { lastOdometerKm: sent.details.lastOdometerKm } : {}) };
  }, [record]);
}


/** Ends the person's open trip: with its route, on the device when there is no connection. `odometer`: Drivers. */
export function useEndTrip(): (trip: Pick<MyTrip, "id" | "plate">, odometer?: string) => Promise<TripChanged> {
  const record = useRecord();
  const access = useFieldAccess();
  const keepRoute = access?.keepRoute;
  return useCallback(async (trip, odometer) => {
    if (!record) {
      const result = await endOwnTrip(odometer === undefined ? undefined : { odometer }).catch(() => ({ ok: false as const, error: "failed" as const }));
      return result.ok ? { ok: true, saved: false } : result;
    }
    await keepRoute?.(trip.id);
    const sent = await record([{ kind: "trip.end", entityId: trip.id, payload: odometer === undefined ? {} : { odometer }, label: trip.plate }]);
    return sent.ok ? { ok: true, saved: sent.saved } : { ok: false, error: sent.error as TripFailure["error"], message: sent.message };
  }, [record, keepRoute]);
}

type FieldTrip = Readonly<{ id: string; destination: string | null; startedAt: string | null }>;
/** The open trip of the field panel, with the one started or ended here. */
export function useLocalFieldTrip(trip: FieldTrip | null): FieldTrip | null {
  const userId = useOffline()?.userId;
  const { shown } = useShown();
  const local = useMemo(() => {
    const ended = new Set(shown.filter((op) => op.kind === "trip.end").map((op) => op.entityId));
    if (trip && !ended.has(trip.id)) return trip;
    const started = shown.findLast((op) => op.kind === "trip.start" && !ended.has(op.entityId));
    return started ? { id: started.entityId!, destination: typeof started.view?.destination === "string" ? started.view.destination : null, startedAt: new Date(started.capturedAt).toISOString() } : null;
  }, [trip, shown]);
  const active = local?.id ?? null;
  useEffect(() => { if (userId) noteActiveTrip(active); }, [userId, active]);
  return local;
}

/** The assigned task the open trip serves, with what was started or ended here. */
export function useTripTask(serverTaskId: string | null): string | null {
  const { shown } = useShown();
  const ended = new Set(shown.filter((op) => op.kind === "trip.end").map((op) => op.entityId));
  const started = shown.findLast((op) => op.kind === "trip.start" && !ended.has(op.entityId));
  if (started) return typeof started.payload.taskId === "string" && started.payload.taskId ? started.payload.taskId : null;
  return ended.size > 0 && !shown.some((op) => op.kind === "trip.start") ? null : serverTaskId;
}

const NONE: readonly OfflineOp[] = [];

/** The operations the page must show over its data, with their files readable; empty where offline work is off. */
function useShown(): { shown: readonly OfflineOp[]; version: number } {
  const offline = useOffline();
  const version = useSyncExternalStore(subscribeFileUrls, fileUrlsVersion, () => 0);
  const ops = offline?.state.ops;
  const dataAt = offline?.dataAt ?? 0;
  const shown = useMemo(() => (ops ? shownOps(ops, dataAt) : NONE), [ops, dataAt]);
  useEffect(() => { if (ops) showFiles(shown.filter((op) => op.kind.startsWith("work.") || op.kind === "card.photo" || op.kind === "trip.start")); }, [ops, shown]);
  return { shown, version };
}

/** The person's own tasks with what was recorded on the device. Unchanged (the same list) when there is nothing. */
export function useLocalReports<T extends readonly WorkReport[] | null | undefined>(reports: T): T | LocalReport[] {
  const { shown, version } = useShown();
  return useMemo(() => {
    void version;
    return shown.length === 0 || (!reports && !shown.some((op) => op.kind === "work.start")) ? reports : overlayReports(reports ?? [], shown, fileUrl);
  }, [reports, shown, version]);
}

/** The plates that already have a task of this type today, with the tasks started on the device. */
export function useTakenPlates(taken: readonly TakenTask[], taskType: string): ReadonlySet<string> {
  const { shown } = useShown();
  return useMemo(() => platesNow(overlayTaken(taken, shown), taskType), [taken, shown, taskType]);
}
const platesNow = (tasks: readonly TakenTask[], taskType: string) => takenPlates(tasks, taskType, Date.now());

/** One task, as it is on the device now: a dialog keeps showing it while photos are added. */
export function useLocalReport(report: WorkReport): LocalReport {
  const { shown, version } = useShown();
  return useMemo(() => { void version; return shown.length === 0 ? report : overlayReport(report, shown, fileUrl); }, [report, shown, version]);
}

/** The person's trips with what was recorded on the device, and which one is open now. */
export function useLocalTrips<T extends TripsShown | null | undefined>(data: T): T {
  const offline = useOffline();
  const { shown, version } = useShown();
  const userId = offline?.userId;
  const local = useMemo(() => { void version; return data && userId ? overlayTrips(data, shown, userId, fileUrl) as T : data; }, [data, shown, userId, version]);
  const active = local?.activeTripId;
  // The route is kept for this trip while there is no connection.
  useEffect(() => { if (userId && active !== undefined) noteActiveTrip(active); }, [userId, active]);
  return local;
}

export function useLocalAssignments<T extends readonly AssignedTask[] | null | undefined>(tasks: T, name = ""): T {
  const { shown } = useShown();
  return useMemo(() => (tasks && shown.length > 0 ? overlayAssignments(tasks, shown, name) as unknown as T : tasks), [tasks, shown, name]);
}

/** The cards of a list, and those opened here that it does not have yet. */
export function useLocalCards(cards: readonly CardSummary[], centers: readonly CenterOption[]): { cards: readonly LocalCard[]; opened: readonly NewCard[] } {
  const { shown } = useShown();
  return useMemo(() => {
    const mine = shown.filter((op) => op.kind.startsWith("card."));
    return mine.length === 0 ? { cards, opened: [] } : { cards: cards.map((card) => overlayCardSummary(card, mine, centers)), opened: newCards(cards, mine) };
  }, [cards, centers, shown]);
}

export function useLocalCard(card: CardDetail, centers: readonly CenterOption[], name: string): LocalCard<CardDetail> {
  const { shown, version } = useShown();
  return useMemo(() => { void version; return overlayCard(card, shown, fileUrl, name, centers); }, [card, centers, name, shown, version]);
}

/** Records one change of a card, based on what the person saw; null where offline work is off. */
export function useCardRecord(): ((card: Pick<CardSummary, "id" | "updatedAt" | "plate">, kind: OpKind, payload?: Record<string, unknown>, files?: NewOp["files"], options?: SaveOptions) => Promise<Sent>) | null {
  const record = useRecord();
  const { shown } = useShown();
  return useMemo(() => record && ((card, kind, payload = {}, files, options) => record([{ kind, payload: { ...cardBase(card, shown), ...payload }, files, label: card.plate }], options)), [record, shown]);
}

export function useLocalItems(items: readonly InventoryItem[]): readonly LocalItem[] {
  const { shown } = useShown();
  return useMemo(() => overlayItems(items, shown), [items, shown]);
}

export type Sent = Readonly<{ ok: true; saved: boolean; result: Readonly<Record<string, unknown>> }> | Readonly<{ ok: false; error: string; /** Said as it is: it is about the device, not the form. */ message?: string; details: Readonly<Record<string, unknown>> | null }>;

export type Recorder = (items: readonly NewOp[], options?: SaveOptions) => Promise<Sent>;

/**
 * Records what the person did: on the device first, then on the server. null where offline work is off: the caller
 * uses its own request, exactly as before. `saved`: it is on the device only, for now.
 */
export function useRecord(): Recorder | null {
  const offline = useOffline();
  return useMemo(() => {
    if (!offline?.on) return null;
    const { save, copy } = offline;
    const failed = (error: string, message: string | undefined, details: Readonly<Record<string, unknown>> | null): Sent => {
      say(message ?? null);
      return { ok: false, error, details, ...(message ? { message } : {}) };
    };
    return async (items, options) => {
      say(null);
      const answer = await save(items, options);
      switch (answer.state) {
        case "synced": return { ok: true, saved: false, result: answer.result };
        case "saved": return { ok: true, saved: true, result: {} };
        case "refused": return failed(answer.error, answer.error in copy.reasons && FOR_EVERY_FORM.has(answer.error) ? copy.reasons[answer.error as keyof typeof copy.reasons] : undefined, answer.details);
        default: return failed("failed", copy.saved[answer.state], null);
      }
    };
  }, [offline]);
}
let said: string | null = null;
const sayListeners = new Set<() => void>();
function say(message: string | null) {
  if (said === message) return;
  said = message;
  sayListeners.forEach((listener) => listener());
}
const listenToSaid = (listener: () => void) => { sayListeners.add(listener); return () => { sayListeners.delete(listener); }; };

/**
 * For a form that closes as soon as its work is on the device: whether it can still open again to show a refusal. Not
 * once it is gone, nor over another dialog: the refusal then waits in the line above the page.
 */
export function useCanReopen(): () => boolean {
  const here = useRef(true);
  useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  return useCallback(() => here.current && document.querySelector("dialog[open]:not([data-message])") === null, []);
}

/** For forms that show an error by its code: what the device itself said about the last save (it is full) instead of "could not save". */
export function useFormError(): (text: string) => string {
  const message = useSyncExternalStore(listenToSaid, () => said, () => null);
  return useCallback((text) => message ?? text, [message]);
}
/** Answers no form has its own words for. */
const FOR_EVERY_FORM = new Set(["branchChanged", "tooOld", "fileLost"]);

/**
 * Reads the page again after something changed. Without a connection it does nothing: a failed read would load the
 * whole page again. `recorded`: what the device recorded and sent is read by `OfflineProvider` itself, once.
 */
export function useRefresh(): (recorded?: boolean) => void {
  const on = useOffline()?.on ?? false;
  const router = useRouter();
  return useCallback((recorded = false) => {
    if (on && (recorded || !getOfflineState().online)) return;
    router.refresh();
  }, [on, router]);
}
