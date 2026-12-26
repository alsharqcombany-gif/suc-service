import "server-only";
import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * Per-account throttle for sign-in, recovery codes and reset emails (production audit v4, 2026-12-16). Every sign-in reaches Supabase
 * Auth from this server's address, so Auth's per-IP limit is shared by all users: one attacker guessing
 * passwords could exhaust it and lock everyone out, and nothing capped guesses against one account.
 * Attempts are counted per key (hashed, never stored in clear): ATTEMPT_LIMIT tries per WINDOW_SECONDS.
 * Fails closed: when the counter cannot be checked the attempt is refused (the caller reports "unavailable").
 */
const ATTEMPT_LIMIT = 10;
const WINDOW_SECONDS = 15 * 60;
/** Reset emails to one address: the same limit whether or not it has an account. */
const RESET_EMAIL_LIMIT = 5;

type ThrottlePurpose = "login" | "recovery" | "reset-email";

export class LoginThrottleUnavailable extends Error {}

export function throttleBucket(purpose: ThrottlePurpose, key: string): string {
  return createHash("sha256").update(`${purpose}:${key.trim().toLowerCase()}`).digest("hex");
}

export async function attemptAllowed(admin: SupabaseClient, purpose: ThrottlePurpose, key: string): Promise<boolean> {
  const { data, error } = await admin.rpc("registration_rate_limit_hit", { p_bucket: throttleBucket(purpose, key), p_limit: purpose === "reset-email" ? RESET_EMAIL_LIMIT : ATTEMPT_LIMIT, p_window_seconds: WINDOW_SECONDS });
  if (error || typeof data !== "boolean") {
    console.error("[auth] throttle unavailable", purpose, error?.code ?? "unexpected-result");
    throw new LoginThrottleUnavailable();
  }
  return data;
}
