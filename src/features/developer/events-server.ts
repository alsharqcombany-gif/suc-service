import "server-only";
import { after } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { checksToRecord, EVENT_COLUMNS, sortOpen, toSystemEvent, type SystemEvent } from "./events";
import type { SystemHealth } from "./health";
import { loadSystemHealth } from "./server";

/** The system is looked at this often while anyone uses the app. */
const WATCH_SECONDS = 5 * 60;
/** Solved problems and past happenings shown (kept 90 days). */
const PAST_LIMIT = 200;

/** Only the live app reports: a copy on a developer's machine uses the same database and has its own faults. */
const reporting = () => process.env.VERCEL_ENV === "production";

function report(source: string, error: unknown) {
  console.error(JSON.stringify({ level: "error", source: `system-events:${source}`, message: error instanceof Error ? error.message.slice(0, 200) : "unknown" }));
}

async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await createSupabaseAdminClient().rpc(name, args);
  if (error) throw new Error(`${name} failed (${error.code ?? "unknown"})`);
  return data;
}

async function record(health: SystemHealth) {
  const checks = checksToRecord(health);
  if (checks.length > 0) await call("record_system_checks", { p_checks: checks });
}

/** Keeps what a health reading found, after the answer has been sent. Never throws. */
export function recordHealthLater(health: SystemHealth) {
  if (!reporting()) return;
  try {
    after(() => record(health).catch((error: unknown) => report("record", error)));
  } catch { /* outside a request */ }
}

let nextLook = 0;

/** Looks at the system when nobody has for five minutes, and keeps what it found. Never throws. */
export async function watchSystem(): Promise<void> {
  if (!reporting() || Date.now() < nextLook) return;
  nextLook = Date.now() + WATCH_SECONDS * 1000;
  try {
    // Many servers run at once; the database lets one of them look.
    if (await call("claim_system_check", { p_seconds: WATCH_SECONDS - 10 })) await record(await loadSystemHealth());
  } catch (error) {
    report("watch", error);
  }
}

/** The same once the current answer has been sent, so nobody waits for it. */
export function watchSystemLater() {
  if (!reporting() || Date.now() < nextLook) return;
  try {
    after(watchSystem);
  } catch { /* outside a request */ }
}

const reportedAt = new Map<string, number>();

/** A page or request of the app that failed: its route pattern and the kind of error, never the address, the text or who. */
export async function recordPageError(route: string, details: Readonly<Record<string, string | null>>): Promise<void> {
  if (!reporting()) return;
  // One page failing for everyone writes once a minute from each server.
  if (Date.now() - (reportedAt.get(route) ?? 0) < 60_000) return;
  reportedAt.set(route, Date.now());
  await call("record_page_error", { p_route: route, p_details: details }).catch((error: unknown) => report("pageError", error));
}

export type SystemEventsPage = Readonly<{ open: SystemEvent[]; past: SystemEvent[]; /** Last time the system was looked at. */ checkedAt: string | null; /** The newest notice shown. */ through: string | null }>;

/** Callers verify the Developer account. */
export async function loadSystemEvents(): Promise<SystemEventsPage> {
  const client = createSupabaseAdminClient();
  const [watch, open, past] = await Promise.all([
    client.from("system_watch").select("checked_at,seen_at").single(),
    client.from("system_events").select(EVENT_COLUMNS).is("resolved_at", null).order("noticed_at", { ascending: false }).limit(PAST_LIMIT),
    client.from("system_events").select(EVENT_COLUMNS).not("resolved_at", "is", null).order("resolved_at", { ascending: false }).limit(PAST_LIMIT),
  ]);
  const error = watch.error ?? open.error ?? past.error;
  if (error || !watch.data) throw new Error(`system events failed (${error?.code ?? "empty"})`);
  const { checked_at, seen_at } = watch.data as { checked_at: string | null; seen_at: string };
  const read = (rows: unknown) => (rows as Parameters<typeof toSystemEvent>[0][]).flatMap((row) => toSystemEvent(row, seen_at) ?? []);
  const shown = { open: sortOpen(read(open.data)), past: read(past.data) };
  // Kept as the database wrote it: a JavaScript date drops the microseconds, and the last notice would stay new.
  const through = [...shown.open, ...shown.past].map((event) => event.noticedAt).sort((a, b) => Date.parse(a) - Date.parse(b) || a.localeCompare(b)).at(-1) ?? null;
  return { ...shown, checkedAt: checked_at, through };
}

export async function markSystemEventsSeen(through: string): Promise<void> {
  await call("mark_system_events_seen", { p_through: through });
}
