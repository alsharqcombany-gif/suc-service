"use server";

import { headers } from "next/headers";
import { getAuditLogger, getAuditRequestContext } from "@/features/audit/server";
import type { AuditEventInput } from "@/features/audit/types";
import { authorize } from "@/features/auth/session";
import { isControlKey, parseControlValue, type Controls } from "@/features/controls/model";
import { readControls, saveControl } from "@/features/controls/server";
import { ledgerReady } from "@/features/offline/flag";
import { runJob, type AppJob } from "@/features/retention/jobs";
import { translationConfigured } from "@/features/translation/google";
import { jobFigures, type JobFigures } from "./settings";

export type SettingsError = "forbidden" | "invalid" | "notReady" | "failed";
export type ControlResult = Readonly<{ ok: true; controls: Controls } | { ok: false; error: SettingsError }>;
export type JobResult = Readonly<{ ok: true; figures: JobFigures } | { ok: false; error: SettingsError }>;

const JOBS: readonly AppJob[] = ["translations", "file_retention", "account_erasure"];

/** The Developer alone, in their own tab (`support:manage` is held by no other role; a view tab is refused by `authorize`). */
async function developer() {
  const auth = await authorize("support:manage");
  return auth.ok && auth.user.role === "developer" && !auth.user.viewedBy ? auth.user : null;
}

async function record(userId: string, event: Pick<AuditEventInput, "action" | "entity" | "changes" | "metadata" | "outcome" | "failureReason">): Promise<boolean> {
  try {
    await getAuditLogger().record({ ...event, actor: { type: "user", userId, role: "Developer" }, request: getAuditRequestContext(await headers()) });
    return true;
  } catch (error) {
    console.error(JSON.stringify({ level: "error", source: "settings:audit", message: error instanceof Error ? error.name : "unknown" }));
    return false;
  }
}

/** Uses one switch. Written in the activity log first: a change that cannot be recorded is not made. */
export async function changeControl(key: unknown, value: unknown): Promise<ControlResult> {
  const user = await developer();
  if (!user) return { ok: false, error: "forbidden" };
  if (!isControlKey(key)) return { ok: false, error: "invalid" };
  const next = parseControlValue(key, value);
  if (next === null) return { ok: false, error: "invalid" };
  const { controls, stored } = await readControls(true);
  if (!stored) return { ok: false, error: "failed" };
  if (key === "translation" && next === true && !translationConfigured()) return { ok: false, error: "notReady" };
  if (key === "offline" && next !== "drain" && !(await ledgerReady())) return { ok: false, error: "notReady" };
  const before = controls[key] ?? "off";
  if (before === next) return { ok: true, controls };

  const event = { action: "settings.changed", entity: { type: "system_setting", id: key }, changes: { before: { value: before }, after: { value: next } } } as const;
  if (!(await record(user.id, { ...event, outcome: "success" }))) return { ok: false, error: "failed" };
  if (!(await saveControl(key, next))) {
    await record(user.id, { ...event, outcome: "failure", failureReason: "internal_error" });
    return { ok: false, error: "failed" };
  }
  return { ok: true, controls: (await readControls(true)).controls };
}

/** Runs a daily job now. The same switches hold: while a deletion is off, the job only counts. */
export async function runJobNow(job: unknown): Promise<JobResult> {
  const user = await developer();
  if (!user) return { ok: false, error: "forbidden" };
  const known = JOBS.find((entry) => entry === job);
  if (!known) return { ok: false, error: "invalid" };
  if (known === "translations" && !translationConfigured()) return { ok: false, error: "notReady" };
  if (!(await record(user.id, { action: "system.job_started", outcome: "success", metadata: { job: known } }))) return { ok: false, error: "failed" };
  const result = await runJob(known);
  return result.ok ? { ok: true, figures: jobFigures(known, result.details) } : { ok: false, error: "failed" };
}
