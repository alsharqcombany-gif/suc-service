"use server";

import { revalidatePath } from "next/cache";
import { authorize } from "@/features/auth/session";
import { isFaultTypeKey, parseFaultDays, parseFaultTypeNames, isBuiltinFaultType, type FaultTypeError } from "./fault-types";
import { createFaultCategory, deleteFaultCategory, reportFaultTypeError, setFaultCategoryHidden, updateFaultCategory } from "./fault-types-server";

/**
 * "Fault categories" (Admin Settings). Every action authorizes
 * `fault-types:manage` on the server and validates its input; cards already
 * created keep their category and expected completion date.
 */

type Result = { ok: true } | { ok: false; error: FaultTypeError };

async function run(source: string, operation: (adminId: string) => Promise<Result>): Promise<Result> {
  const auth = await authorize("fault-types:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await operation(auth.user.id);
    if (!result.ok) return result;
  } catch (error) {
    reportFaultTypeError(source, error);
    return { ok: false, error: "failed" };
  }
  revalidatePath("/[locale]/account/settings", "page");
  return { ok: true };
}

/** Adds a category: four names and its days. */
export async function addFaultCategory(names: unknown, days: unknown): Promise<Result> {
  const parsedNames = parseFaultTypeNames(names);
  if (!parsedNames.ok) return parsedNames;
  const parsedDays = parseFaultDays(days);
  if (!parsedDays.ok) return parsedDays;
  return run("add", (adminId) => createFaultCategory(adminId, parsedNames.value, parsedDays.value));
}

/** Saves a category's days and Supervisor choice; for an added category, its four names too. */
export async function saveFaultCategory(key: unknown, days: unknown, names: unknown): Promise<Result> {
  if (!isFaultTypeKey(key)) return { ok: false, error: "invalidKey" };
  const parsedDays = parseFaultDays(days);
  if (!parsedDays.ok) return parsedDays;
  let parsedNames = null;
  if (!isBuiltinFaultType(key)) {
    const result = parseFaultTypeNames(names);
    if (!result.ok) return result;
    parsedNames = result.value;
  }
  return run("save", (adminId) => updateFaultCategory(adminId, key, parsedDays.value, parsedNames));
}

export async function setFaultCategoryVisibility(key: unknown, hidden: unknown): Promise<Result> {
  if (!isFaultTypeKey(key) || typeof hidden !== "boolean") return { ok: false, error: "invalidKey" };
  return run("visibility", (adminId) => setFaultCategoryHidden(adminId, key, hidden));
}

export async function removeFaultCategory(key: unknown): Promise<Result> {
  if (!isFaultTypeKey(key)) return { ok: false, error: "invalidKey" };
  return run("delete", () => deleteFaultCategory(key));
}
