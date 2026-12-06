"use server";

import { authorize } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import type { Actor } from "@/features/maintenance/server";
import { parseRating, parseWorkshopForm, type WorkshopError } from "./model";
import { createWorkshop, rateWorkshop, reportWorkshopError, setWorkshopActive, updateWorkshop } from "./server";

export type WorkshopActionResult<T = undefined> = Readonly<{ ok: true; value: T } | { ok: false; error: WorkshopError }>;

type Fields = Record<string, unknown>;

async function run<T>(source: string, work: (who: Actor) => Promise<WorkshopActionResult<T>>): Promise<WorkshopActionResult<T>> {
  const auth = await authorize("workshops:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    return await work({ id: auth.user.id, unrestricted: auth.user.role === "developer" });
  } catch (error) {
    reportWorkshopError(source, error);
    return { ok: false, error: "failed" };
  }
}

const fields = (input: unknown): Fields => (input && typeof input === "object" ? (input as Fields) : {});

export async function saveWorkshop(id: unknown, input: unknown): Promise<WorkshopActionResult<string>> {
  return run("save", async (who) => {
    const source = fields(input);
    const parsed = parseWorkshopForm(source);
    if (!parsed.ok) return parsed;
    if (id === null || id === undefined || id === "") return createWorkshop(who, parsed.value);
    if (!isUuid(id) || typeof source.updatedAt !== "string") return { ok: false, error: "invalid" };
    const result = await updateWorkshop(who, id, parsed.value, source.updatedAt);
    return result.ok ? { ok: true, value: id } : result;
  });
}

export async function changeWorkshopActive(id: unknown, active: unknown): Promise<WorkshopActionResult> {
  return run("status", async (who) => {
    if (!isUuid(id) || typeof active !== "boolean") return { ok: false, error: "invalid" };
    return setWorkshopActive(who, id, active);
  });
}

export async function saveWorkshopRating(id: unknown, input: unknown): Promise<WorkshopActionResult> {
  return run("rate", async (who) => {
    const rating = parseRating(fields(input));
    if (!isUuid(id)) return { ok: false, error: "invalid" };
    if (!rating) return { ok: false, error: "rating" };
    return rateWorkshop(who, id, rating);
  });
}
