import "server-only";
import { trustedProxyCountFromEnv } from "@/features/audit/request-context";
import { readControls } from "@/features/controls/server";
import type { Controls } from "@/features/controls/model";
import { ledgerReady } from "@/features/offline/flag";
import { summarizeDueFiles, type FileKind, type RetentionClient } from "@/features/retention/files";
import type { AppJob } from "@/features/retention/jobs";
import { translationConfigured } from "@/features/translation/google";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { loadSystemHealth } from "./server";
import { missingSetup, type SetupKey } from "./settings";
import { projectRef } from "./supabase-plan";

export type DeveloperSettingsData = Readonly<{
  controls: Controls;
  /** The switches can be used: their table is there and answered. */
  usable: boolean;
  /** Services that cannot be switched on yet. */
  ready: Readonly<{ translation: boolean; offline: boolean }>;
  /** What would be deleted now; null: could not be counted. */
  due: Readonly<Record<"photo_deletion" | "voice_deletion" | "account_erasure", number | null>>;
  openTrips: number | null;
  lastRuns: Readonly<Partial<Record<AppJob, { at: string; ok: boolean }>>>;
  missing: readonly SetupKey[];
  supabaseHref: string;
}>;

async function dueNow(): Promise<DeveloperSettingsData["due"]> {
  const client = createSupabaseAdminClient();
  const files = (kind: FileKind) => summarizeDueFiles(client as unknown as RetentionClient, kind).then((summary) => (typeof summary.due === "number" ? summary.due : null), () => null);
  const accounts = async () => {
    const { data, error } = await client.rpc("account_purge_due", { p_limit: 100 });
    return error || !Array.isArray(data) ? null : data.length;
  };
  const [photo_deletion, voice_deletion, account_erasure] = await Promise.all([files("photo"), files("voice"), accounts().catch(() => null)]);
  return { photo_deletion, voice_deletion, account_erasure };
}

/** Callers verify the Developer account. No key or secret is in the answer, only whether it is set. */
export async function loadDeveloperSettings(): Promise<DeveloperSettingsData> {
  const { env } = process;
  const [{ controls, stored }, health, offline, due] = await Promise.all([readControls(true), loadSystemHealth(), ledgerReady(), dueNow()]);
  const ref = projectRef(env.NEXT_PUBLIC_SUPABASE_URL);
  const runs = (["translations", "file_retention", "account_erasure"] as const).flatMap((job) => {
    const run = health.metrics?.maintenance_runs.find((entry) => entry.job === job);
    return run ? [[job, { at: run.finished_at ?? run.started_at, ok: run.status === "succeeded" }] as const] : [];
  });
  return {
    controls, usable: stored, ready: { translation: translationConfigured(), offline }, due,
    openTrips: health.metrics?.open_trips.total ?? null,
    lastRuns: Object.fromEntries(runs),
    missing: missingSetup({
      // The jobs refuse a shorter secret (features/retention/cron.ts).
      dailyJobs: (env.CRON_SECRET ?? "").length >= 16, translationKey: translationConfigured(), auditSeal: Boolean(env.AUDIT_INTEGRITY_KEY),
      proxies: trustedProxyCountFromEnv(), planSource: health.planSource, auditFingerprint: Boolean(env.AUDIT_FINGERPRINT_KEY),
    }),
    supabaseHref: ref ? `https://supabase.com/dashboard/project/${ref}` : "https://supabase.com/dashboard",
  };
}
