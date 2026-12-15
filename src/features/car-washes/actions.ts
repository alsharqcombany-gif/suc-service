"use server";

import { authorize } from "@/features/auth/session";
import { isCarWashId, parseCarWashForm, type CarWashError } from "./model";
import { createCarWash, reportCarWashError, setCarWashStatus, updateCarWash } from "./server";

/**
 * Car wash actions (Workers only, `carwashes:manage`). The branch and the
 * creator always come from the signed-in account on the server; anything the
 * client sends for them is ignored. While viewing another account every write
 * is refused by `authorize`.
 */

export type CarWashActionResult<T = undefined> = Readonly<{ ok: true; value: T } | { ok: false; error: CarWashError }>;

type Fields = Record<string, unknown>;
const fields = (input: unknown): Fields => (input && typeof input === "object" ? (input as Fields) : {});

async function run<T>(source: string, work: (viewerId: string) => Promise<CarWashActionResult<T>>): Promise<CarWashActionResult<T>> {
  const auth = await authorize("carwashes:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    return await work(auth.user.id);
  } catch (error) {
    reportCarWashError(source, error);
    return { ok: false, error: "failed" };
  }
}

/** Adds a car wash (`id` empty) or edits one the caller added. */
export async function saveCarWash(id: unknown, input: unknown): Promise<CarWashActionResult<string>> {
  return run("save", async (viewerId) => {
    const source = fields(input);
    const parsed = parseCarWashForm(source);
    if (!parsed.ok) return parsed;
    if (id === null || id === undefined || id === "") return createCarWash(viewerId, parsed.value);
    if (!isCarWashId(id) || typeof source.updatedAt !== "string") return { ok: false, error: "invalid" };
    const result = await updateCarWash(viewerId, id, parsed.value, source.updatedAt);
    return result.ok ? { ok: true, value: id } : result;
  });
}

export async function changeCarWashStatus(id: unknown, active: unknown): Promise<CarWashActionResult> {
  return run("status", async (viewerId) => {
    if (!isCarWashId(id) || typeof active !== "boolean") return { ok: false, error: "invalid" };
    return setCarWashStatus(viewerId, id, active ? "active" : "inactive");
  });
}
