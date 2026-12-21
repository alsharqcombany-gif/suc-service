import { createHash, randomBytes } from "node:crypto";

/**
 * The pending-registration device cookie.
 *
 * Set once, on the browser that submitted a registration request. It holds 32
 * random bytes; the database stores only their SHA-256 hash. It is not a
 * session and grants no access: the proxy uses its presence only to keep the
 * browser on the pending page, and the server uses it only to look up that one
 * request's status and, after approval, to sign the applicant in once.
 */
export const REGISTRATION_DEVICE_COOKIE = "suc-registration";

/** Sliding lifetime while the request is pending (renewed on each status check). */
export const REGISTRATION_DEVICE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

/** How long an approval can still sign the applicant in automatically on that device. */
export const APPROVAL_HANDOFF_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/** How long a rejection is still shown on that device. */
export const REJECTION_NOTICE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/** How often the open pending page asks for the decision (the applicant is signed in within this delay of the approval). */
export const PENDING_POLL_INTERVAL_MS = 3_000;

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export function newDeviceToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Null for anything that is not a well-formed token (never hashed, never queried). */
export function deviceTokenHash(token: string | null | undefined): string | null {
  if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) return null;
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function deviceCookieOptions(secure: boolean) {
  return {
    httpOnly: true,
    sameSite: "lax" as const,
    secure,
    path: "/",
    maxAge: REGISTRATION_DEVICE_MAX_AGE_SECONDS,
  };
}

/** What the pending page shows for the device's request. */
export type DeviceRegistrationStatus = "pending" | "approved" | "rejected" | "none";

/** Answer of `POST /api/registration/device`. `retry`: the status could not be read (try again later). `failed`: the approval was used but signing in failed (use the password). */
export type DeviceSyncResult = "pending" | "signedIn" | "rejected" | "none" | "retry" | "failed";
