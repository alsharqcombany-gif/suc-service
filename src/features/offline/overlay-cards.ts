import { parseActualCost, parseCardForm, parseInspection, parseStageInput, type CardSummary } from "../maintenance/model";
import type { CardDetail } from "../maintenance/server";
import { isUnsent, needsPerson, type OfflineOp } from "./model";
import type { FileUrls } from "./overlay";

/** Maintenance cards with what was recorded on the device over the page's data (see `overlay.ts`). */

type OnDevice = Readonly<{ onDevice?: boolean }>;
export type LocalCard<T extends CardSummary = CardSummary> = T & OnDevice;

const NO_CENTERS: ReadonlySet<string> = new Set();
const fields = (value: unknown) => (value && typeof value === "object" ? value as Record<string, unknown> : {});
const iso = (ms: number) => new Date(ms).toISOString();
/** Changes that give the card a new version; a photo does not. */
const EDITS: readonly string[] = ["card.create", "card.update", "card.stage", "card.inspection", "card.addTask", "card.completeTask"];

const ofCard = (cardId: string) => (op: OfflineOp) => op.kind.startsWith("card.") && op.payload.cardId === cardId;

/** What an edit is based on: the version on the page, and the person's own last edit since (the server knows the version that one made). */
export function cardBase(card: Pick<CardSummary, "id" | "updatedAt">, shown: readonly OfflineOp[]): { cardId: string; updatedAt: string; after?: string } {
  const last = shown.filter((op) => ofCard(card.id)(op) && EDITS.includes(op.kind)).sort((a, b) => a.seq - b.seq).at(-1);
  return { cardId: card.id, updatedAt: card.updatedAt, ...(last ? { after: last.id } : {}) };
}

/** The stage and the fields of the card's form. */
export function overlayCardSummary<T extends CardSummary>(card: T, shown: readonly OfflineOp[], centers: readonly Readonly<{ id: string; name: string; kind: "internal" | "external" }>[] = []): LocalCard<T> {
  let next: LocalCard<T> = card;
  for (const op of shown.filter(ofCard(card.id))) {
    if (isUnsent(op) && !next.onDevice) next = { ...next, onDevice: true };
    if (op.kind === "card.stage") {
      const parsed = parseStageInput(fields(op.payload.input));
      if (!parsed.ok) continue;
      const { next: stage, holdReason, holdNote } = parsed.value;
      next = { ...next, stage, holdReason, holdNote, holdResumeStage: stage === "on_hold" ? next.stage : null, stageChangedAt: iso(op.capturedAt), closedAt: stage === "closed" ? iso(op.capturedAt) : next.closedAt };
    }
    if (op.kind === "card.update") {
      const input = fields(op.payload.input);
      const parsed = parseCardForm(input, { requireVehicle: false, internalCenterIds: NO_CENTERS });
      if (!parsed.ok) continue;
      const { description, faultType, priority, centerId, transportBy, expectedDurationHours, estimatedCost, workshopEntryAt, followUpAfterHours, dueAt, technicians, notes } = parsed.value;
      const center = centers.find((item) => item.id === centerId);
      const actualCost = parseActualCost(input.actualCost);
      next = {
        ...next, faultType, priority, centerId, estimatedCost, workshopEntryAt, followUpAfterHours, dueAt: next.dueAt ?? dueAt, actualCost: actualCost === undefined ? next.actualCost : actualCost,
        ...(faultType === next.faultType ? {} : { faultTypeNames: null }),
        ...(centerId === next.centerId ? {} : { centerName: center?.name ?? null, centerKind: center?.kind ?? null }),
        ...("description" in card ? { description, transportBy, expectedDurationHours, technicians, notes } : {}),
      };
    }
  }
  return next;
}

/** The whole card page. */
export function overlayCard(card: CardDetail, shown: readonly OfflineOp[], files: FileUrls, name: string, centers: Parameters<typeof overlayCardSummary>[2]): LocalCard<CardDetail> {
  const mine = shown.filter(ofCard(card.id));
  if (mine.length === 0) return card;
  let next = overlayCardSummary(card, mine, centers);
  for (const op of mine) {
    const at = iso(op.capturedAt);
    switch (op.kind) {
      case "card.addTask":
        // Once stored, the server's own row says the same: only one of the two is shown.
        if (isUnsent(op) || !next.tasks.some((task) => task.title === op.payload.title)) next = { ...next, tasks: [...next.tasks, { id: `local:${op.id}`, title: String(op.payload.title ?? ""), completedAt: null, completedBy: null, createdAt: at }] };
        break;
      case "card.completeTask":
        next = { ...next, tasks: next.tasks.map((task) => (task.id === op.payload.taskId && !task.completedAt ? { ...task, completedAt: at, completedBy: name } : task)) };
        break;
      case "card.inspection": {
        const parsed = parseInspection(fields(op.payload.input));
        if (parsed.ok) next = { ...next, inspection: { ...parsed.value, by: name, at } };
        break;
      }
      case "card.photo": {
        const url = files(op.id, op.files[0]?.id ?? "");
        if (!next.photos.some((photo) => photo.id === op.id || photo.url?.includes(op.id))) next = { ...next, photos: [{ id: op.id, createdAt: at, url: url ?? "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==" }, ...next.photos] };
        break;
      }
    }
  }
  return next;
}

export type NewCard = Readonly<{ id: string; plate: string; description: string; createdAt: string }>;
/** Cards opened on the device that the page's data does not have. */
export function newCards(cards: readonly Pick<CardSummary, "id">[], shown: readonly OfflineOp[]): NewCard[] {
  return shown.filter((op) => op.kind === "card.create" && !needsPerson(op) && !cards.some((card) => card.id === op.result?.id)).sort((a, b) => b.seq - a.seq)
    .map((op) => ({ id: op.id, plate: String(op.payload.plate ?? ""), description: String(op.payload.description ?? ""), createdAt: iso(op.capturedAt) }));
}
