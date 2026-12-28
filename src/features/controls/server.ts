import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { controlsFrom, defaultControls, unreadControls, type Controls } from "./model";

/** Each server reads the switches again after this, so a change reaches all of them within seconds. */
const KEPT_MS = 5_000;
/** Every page asks: a slow database must not hold them all back. */
const WAIT_MS = 2_000;

/** stored: the switches can be used (their table exists and answered). answered: the database said something, if only that the table is missing. */
export type ControlsRead = Readonly<{ controls: Controls; stored: boolean; answered: boolean }>;

let kept: { until: number; answer: Promise<ControlsRead> } | null = null;
let last: ControlsRead | null = null;

const missing = (code: string | undefined) => code === "42P01" || code === "PGRST205";

async function read(): Promise<ControlsRead> {
  try {
    const { data, error } = await createSupabaseAdminClient().from("system_controls").select("key,value").retry(false).abortSignal(AbortSignal.timeout(WAIT_MS));
    if (!error) return (last = { controls: controlsFrom(data ?? [], process.env), stored: true, answered: true });
    // Before the migration: the server's variables decide, as they always did.
    if (missing(error.code)) return { controls: defaultControls(process.env), stored: false, answered: true };
    console.warn(JSON.stringify({ level: "warn", source: "controls:read", code: error.code }));
  } catch (error) {
    console.warn(JSON.stringify({ level: "warn", source: "controls:read", code: error instanceof Error ? error.name : "unknown" }));
  }
  return { controls: last?.controls ?? unreadControls(process.env), stored: false, answered: false };
}

/** The switches as they are now. Never rejects; while they cannot be read, the last ones known hold. */
export function readControls(fresh = false): Promise<ControlsRead> {
  if (fresh || !kept || Date.now() >= kept.until) kept = { until: Date.now() + KEPT_MS, answer: read() };
  return kept.answer;
}

export const loadControls = async (): Promise<Controls> => (await readControls()).controls;

/** For a deletion: the switches read now, never kept ones. An unreadable switch deletes nothing. */
export async function loadDeletionControls(): Promise<Pick<Controls, "photo_deletion" | "voice_deletion" | "account_erasure">> {
  const { data, error } = await createSupabaseAdminClient().from("system_controls").select("key,value");
  if (!error) return controlsFrom(data ?? [], process.env);
  return missing(error.code) ? defaultControls(process.env) : unreadControls(process.env);
}

export async function saveControl(key: string, value: boolean | string): Promise<boolean> {
  const { error } = await createSupabaseAdminClient().rpc("set_system_control", { p_key: key, p_value: value });
  if (error) console.error(JSON.stringify({ level: "error", source: "controls:save", code: error.code }));
  kept = null;
  return !error;
}
