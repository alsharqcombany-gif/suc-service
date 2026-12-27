"use server";

import { revalidatePath } from "next/cache";
import { authorize } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { isLocale } from "@/i18n/config";
import { isFaultLevel, parseFaultCategoryNames, type FaultError } from "./model";
import {
  createFaultReportCategory, deleteFaultReportCategory, linkFaultCard, loadFaultBasics, loadFaultForm, reportFaultError,
  setFaultReportCategoryHidden, updateFaultReportCategory, type FaultBasics, type FaultForm,
} from "./server";

/**
 * Fault reports «اكتشاف عطل» (2026-12-22). Every action authorizes on the server and validates its input:
 * categories `fault-types:manage` (Admin Settings), the Worker's form `work:submit` (own task only),
 * linking a card `maintenance:manage` (the report and the card in the Supervisor's scope).
 * The report itself is created by `POST /api/work-reports/[id]/fault` (it carries a recording).
 */

type Result = { ok: true } | { ok: false; error: FaultError };

async function admin(source: string, operation: (adminId: string) => Promise<{ ok: true; value: undefined } | { ok: false; error: FaultError }>): Promise<Result> {
  const auth = await authorize("fault-types:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await operation(auth.user.id);
    if (!result.ok) return result;
  } catch (error) {
    reportFaultError(source, error);
    return { ok: false, error: "failed" };
  }
  revalidatePath("/[locale]/account/settings", "page");
  return { ok: true };
}

export async function addFaultReportCategory(names: unknown, level: unknown): Promise<Result> {
  const parsed = parseFaultCategoryNames(names);
  if (!parsed.ok) return parsed;
  if (!isFaultLevel(level)) return { ok: false, error: "invalidLevel" };
  return admin("addCategory", (adminId) => createFaultReportCategory(adminId, parsed.value, level));
}

export async function saveFaultReportCategory(id: unknown, names: unknown, level: unknown): Promise<Result> {
  if (!isUuid(id)) return { ok: false, error: "invalidCategory" };
  const parsed = parseFaultCategoryNames(names);
  if (!parsed.ok) return parsed;
  if (!isFaultLevel(level)) return { ok: false, error: "invalidLevel" };
  return admin("saveCategory", (adminId) => updateFaultReportCategory(adminId, id, parsed.value, level));
}

export async function setFaultReportCategoryVisibility(id: unknown, hidden: unknown): Promise<Result> {
  if (!isUuid(id) || typeof hidden !== "boolean") return { ok: false, error: "invalidCategory" };
  return admin("hideCategory", (adminId) => setFaultReportCategoryHidden(adminId, id, hidden));
}

export async function removeFaultReportCategory(id: unknown): Promise<Result> {
  if (!isUuid(id)) return { ok: false, error: "invalidCategory" };
  return admin("deleteCategory", () => deleteFaultReportCategory(id));
}

/** The "Fault detected" dialog of the Worker's own task in progress: categories, what the task's type does, an earlier report. */
export async function loadFaultReportForm(reportId: unknown, locale: unknown): Promise<{ ok: true; value: FaultForm } | { ok: false; error: FaultError }> {
  if (!isUuid(reportId) || typeof locale !== "string" || !isLocale(locale)) return { ok: false, error: "notFound" };
  const auth = await authorize("work:submit", { readOnly: true, duringTask: true });
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    return await loadFaultForm(auth.user.id, reportId, locale);
  } catch (error) {
    reportFaultError("form", error);
    return { ok: false, error: "failed" };
  }
}

/** Kept on the device for the dialog without a connection; null for who does not report faults. */
export async function readFaultBasics(locale: unknown): Promise<FaultBasics | null> {
  if (typeof locale !== "string" || !isLocale(locale)) return null;
  const auth = await authorize("work:submit", { readOnly: true, duringTask: true });
  if (!auth.ok) return null;
  try {
    return await loadFaultBasics(locale);
  } catch (error) {
    reportFaultError("basics", error);
    return null;
  }
}

/** Records the maintenance card opened (or already open) for a report. */
export async function linkFaultReportCard(faultId: unknown, cardId: unknown): Promise<Result> {
  if (!isUuid(faultId) || !isUuid(cardId)) return { ok: false, error: "notFound" };
  const auth = await authorize("maintenance:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  try {
    const result = await linkFaultCard({ id: auth.user.id, unrestricted: auth.user.role === "developer" }, faultId, cardId);
    if (!result.ok) return result;
  } catch (error) {
    reportFaultError("link", error);
    return { ok: false, error: "failed" };
  }
  revalidatePath("/[locale]/supervisor/[section]", "page");
  return { ok: true };
}
