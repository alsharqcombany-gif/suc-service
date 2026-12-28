/**
 * The Developer's Settings page: the switches are in features/controls. This is what a switch cannot do: keys that are
 * set outside the app, in Vercel or Supabase. Only the ones still missing are shown. Pure.
 */
import type { PlanSource } from "./health";

/** The environment variable behind each, for whoever sets it. */
export const SETUP_VARIABLES = {
  dailyJobs: "CRON_SECRET",
  translationKey: "GOOGLE_TRANSLATE_API_KEY",
  auditSeal: "AUDIT_INTEGRITY_KEY",
  visitorAddress: "TRUSTED_PROXY_COUNT",
  plan: "SUPABASE_ACCESS_TOKEN",
  auditFingerprint: "AUDIT_FINGERPRINT_KEY",
} as const;
export type SetupKey = keyof typeof SETUP_VARIABLES;
export const SETUP_KEYS = Object.keys(SETUP_VARIABLES) as SetupKey[];

export type SetupInput = Readonly<{ dailyJobs: boolean; translationKey: boolean; auditSeal: boolean; proxies: number; planSource: PlanSource; auditFingerprint: boolean }>;

/** What is still missing, the most needed first. */
export function missingSetup(input: SetupInput): SetupKey[] {
  const ready: Record<SetupKey, boolean> = {
    dailyJobs: input.dailyJobs, translationKey: input.translationKey, auditSeal: input.auditSeal, visitorAddress: input.proxies > 0,
    // Supabase not answering for a moment is not a missing key.
    plan: input.planSource === "supabase" || input.planSource === "unreadable", auditFingerprint: input.auditFingerprint,
  };
  return SETUP_KEYS.filter((key) => !ready[key]);
}

/** What a job did, in the figures the page shows. `off`: nothing was allowed to be deleted, so it only counted. */
export type JobFigures = Readonly<{ off: boolean; done: number; waiting: number }>;

const amount = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const part = (value: unknown): Record<string, unknown> => (value && typeof value === "object" ? (value as Record<string, unknown>) : {});

export function jobFigures(job: "file_retention" | "account_erasure" | "translations", details: Record<string, unknown>): JobFigures {
  if (job === "translations") return { off: false, done: amount(part(details.translated).translated), waiting: 0 };
  if (job === "account_erasure") return { off: details.erasing !== true, done: amount(details.erased), waiting: Math.max(0, amount(details.due) - amount(details.erased)) };
  const kinds = [part(details.photo), part(details.voice)];
  const done = kinds.reduce((sum, kind) => sum + amount(kind.deleted), 0);
  return { off: kinds.every((kind) => kind.deleting !== true), done, waiting: Math.max(0, kinds.reduce((sum, kind) => sum + amount(kind.due), 0) - done) };
}
