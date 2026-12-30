"use server";

import { revalidatePath } from "next/cache";
import { getContentText } from "@/features/translation/server";
import { currentReportDocument } from "@/components/admin/reports-columns";
import { authorize } from "@/features/auth/session";
import type { ExportDocument } from "@/features/reports/export";
import { isLocale } from "@/i18n/config";
import { getMessages } from "@/i18n/dictionaries";
import { isEmployeeRole, isReportTab } from "./model";
import { deleteReportDownload, loadMonthReport, readReportDownload, recordReportDownload, resolveReportPeriod } from "./server";

export type ReportDownloadResult =
  | { ok: true; document: ExportDocument; /** False when the history could not record it (the report still prints). */ saved: boolean }
  | { ok: false; error: "forbidden" | "notFound" | "failed" };

/**
 * "Download current report": builds the report on the server for the given
 * tab, month and filters (only from data the caller may see), records an exact
 * copy in the caller's download history, and returns it to print.
 */
export async function downloadCurrentReport(raw: Readonly<{ locale?: unknown; tab?: unknown; month?: unknown; branch?: unknown; role?: unknown }>): Promise<ReportDownloadResult> {
  const auth = await authorize("reports:view");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  const input = raw && typeof raw === "object" ? raw : {};
  const locale = typeof input.locale === "string" && isLocale(input.locale) ? input.locale : "ar";
  // The supervisor accounts tab (2026-12-22) has no download of its own.
  const tab = isReportTab(input.tab) && input.tab !== "accounts" ? input.tab : "overview";
  const role = tab === "employees" && isEmployeeRole(input.role) ? input.role : null;
  const { now, month, range } = resolveReportPeriod(input.month);

  const result = await loadMonthReport({ range, branch: input.branch }, locale, now);
  if (!result.ok) return { ok: false, error: result.reason === "forbidden" ? "forbidden" : "failed" };
  const report = currentReportDocument({ messages: await getMessages(locale), locale, tab, month, role, now, data: result.data, tx: await getContentText(locale, result.data) });

  const saved = await recordReportDownload(auth.user.id, {
    tab,
    month,
    branchId: report.branchId,
    branchName: report.branchName,
    employeeRole: role,
    title: report.title,
    includesFinancial: report.includesFinancial,
    document: report.document,
  }).catch(() => false);
  if (saved) revalidatePath("/[locale]", "layout");
  return { ok: true, document: report.document, saved };
}

/** Downloads one of the caller's previous reports again, exactly as it was. */
export async function downloadSavedReport(id: unknown): Promise<ReportDownloadResult> {
  const auth = await authorize("reports:view");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  if (typeof id !== "string") return { ok: false, error: "notFound" };
  try {
    const document = await readReportDownload(auth.user.id, id);
    return document && typeof document === "object" ? { ok: true, document: document as ExportDocument, saved: true } : { ok: false, error: "notFound" };
  } catch {
    return { ok: false, error: "failed" };
  }
}

/** Deletes one of the caller's own previous reports (user request 2026-12-30). */
export async function deleteSavedReport(id: unknown): Promise<{ ok: boolean }> {
  const auth = await authorize("reports:view");
  if (!auth.ok || typeof id !== "string") return { ok: false };
  const ok = await deleteReportDownload(auth.user.id, id).catch(() => false);
  if (ok) revalidatePath("/[locale]", "layout");
  return { ok };
}
