"use server";

import { authorize } from "@/features/auth/session";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { isUuid, parseActualCost, parseCardForm, parseInspection, parseStageInput, parseTaskTitle, type CardError } from "./model";
import { dueForDuration, durationForNewCard } from "./fault-types";
import { getFaultCategory } from "./fault-types-server";
import {
  addTask,
  completeTask,
  createCard,
  internalCenterIds,
  reportMaintenanceError,
  saveInspection,
  serverBranchOf,
  setCardStage,
  updateCard,
  type Actor,
} from "./server";

/**
 * Maintenance card actions. Each one checks `maintenance:manage` on the
 * server, validates the input, and lets the data layer scope the card to the
 * caller (database functions repeat the scope check in the same transaction).
 */

export type CardActionResult<T = undefined> = Readonly<{ ok: true; value: T } | { ok: false; error: CardError }>;

type Fields = Record<string, unknown>;

async function actor(): Promise<Actor | null> {
  const auth = await authorize("maintenance:manage");
  if (!auth.ok) return null;
  return { id: auth.user.id, unrestricted: auth.user.role === "developer" };
}

function fields(input: unknown): Fields {
  return input && typeof input === "object" ? (input as Fields) : {};
}

async function run<T>(source: string, work: (who: Actor) => Promise<CardActionResult<T>>): Promise<CardActionResult<T>> {
  const who = await actor();
  if (!who) return { ok: false, error: "forbidden" };
  try {
    return await work(who);
  } catch (error) {
    reportMaintenanceError(source, error);
    return { ok: false, error: "failed" };
  }
}

export async function createMaintenanceCard(input: unknown): Promise<CardActionResult<string>> {
  return run("create", async (who) => {
    const source = fields(input);
    const client = createSupabaseAdminClient();
    // The card belongs to the Supervisor's own branch, read from the account and never from the browser (2026-12-27).
    const [branchId, centerIds] = await Promise.all([serverBranchOf(client, who.id), internalCenterIds(client)]);
    const parsed = parseCardForm({ ...source, branchId }, { requireVehicle: true, internalCenterIds: centerIds });
    if (!parsed.ok) return parsed;
    // Fault categories (2026-12-13): the expected completion date comes from the category's range, never from the browser;
    // the Supervisor may choose hours when the category's minimum is in hours (2026-12-17).
    const category = await getFaultCategory(parsed.value.faultType);
    if (!category || category.hidden) return { ok: false, error: "fault_type" };
    const duration = durationForNewCard(category, source.faultDays, source.faultUnit);
    if (duration === null) return { ok: false, error: "fault_days" };
    return createCard(who, { ...parsed.value, dueAt: dueForDuration(Date.now(), duration) });
  });
}

export async function updateMaintenanceCard(cardId: unknown, input: unknown): Promise<CardActionResult> {
  return run("update", async (who) => {
    const source = fields(input);
    if (!isUuid(cardId) || typeof source.updatedAt !== "string") return { ok: false, error: "invalid" };
    const parsed = parseCardForm(source, { requireVehicle: false, internalCenterIds: await internalCenterIds(createSupabaseAdminClient()) });
    if (!parsed.ok) return parsed;
    const actualCost = parseActualCost(source.actualCost);
    if (actualCost === undefined) return { ok: false, error: "invalid" };
    return updateCard(who, cardId, parsed.value, actualCost, source.updatedAt);
  });
}

export async function changeCardStage(cardId: unknown, input: unknown): Promise<CardActionResult<string>> {
  return run("stage", async (who) => {
    const source = fields(input);
    if (!isUuid(cardId)) return { ok: false, error: "invalid" };
    const parsed = parseStageInput(source);
    if (!parsed.ok) return parsed;
    return setCardStage(who, cardId, parsed.value, typeof source.updatedAt === "string" ? source.updatedAt : null);
  });
}

export async function saveCardInspection(cardId: unknown, input: unknown): Promise<CardActionResult> {
  return run("inspection", async (who) => {
    const source = fields(input);
    if (!isUuid(cardId) || typeof source.updatedAt !== "string") return { ok: false, error: "invalid" };
    const parsed = parseInspection(source);
    if (!parsed.ok) return parsed;
    return saveInspection(who, cardId, parsed.value, source.updatedAt);
  });
}

export async function addCardTask(cardId: unknown, title: unknown): Promise<CardActionResult> {
  return run("addTask", async (who) => {
    const parsed = parseTaskTitle(title);
    if (!isUuid(cardId) || parsed === null) return { ok: false, error: "task" };
    return addTask(who, cardId, parsed);
  });
}

export async function completeCardTask(cardId: unknown, taskId: unknown): Promise<CardActionResult> {
  return run("completeTask", async (who) => {
    if (!isUuid(cardId) || !isUuid(taskId)) return { ok: false, error: "task" };
    return completeTask(who, cardId, taskId);
  });
}
