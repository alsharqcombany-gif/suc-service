/**
 * Profile pictures (user request 2026-12-21): every account can upload its own,
 * and it shows wherever that person is shown.
 *
 * The picture's version (a random id) is held in `app_metadata.avatar`, which
 * only the server writes, beside the display name. The file is
 * `{account id}/{version}.jpg` in the private bucket `profile-pictures`
 * (migration 20261221160000), served to signed-in accounts by
 * GET /api/avatars/{account id}/{version}. A new picture gets a new version, so
 * browsers can keep each one for good.
 */

/** Longest side sent by the device: sharp in the largest avatar (76 px) on 2x screens, also for tall photos. */
export const AVATAR_EDGE = 320;
/** Largest file accepted (mirror of the bucket's limit). */
export const AVATAR_MAX_BYTES = 512 * 1024;

export type AvatarError = "invalidImage" | "imageTooLarge" | "forbidden" | "failed";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The file of an account's picture, or null when either id is malformed. */
export function avatarPath(accountId: string, version: string): string | null {
  return UUID.test(accountId) && UUID.test(version) ? `${accountId}/${version}.jpg` : null;
}

/** The version of the account's current picture, or null when it has none. */
export function avatarVersion(appMetadata: unknown): string | null {
  if (!appMetadata || typeof appMetadata !== "object") return null;
  const value = (appMetadata as Record<string, unknown>).avatar;
  return typeof value === "string" && UUID.test(value) ? value : null;
}

/** The address of the account's picture, or null when it has none. */
export function avatarUrlOf(user: Readonly<{ id: string; app_metadata?: unknown }>): string | null {
  const version = avatarVersion(user.app_metadata);
  return version ? `/api/avatars/${user.id}/${version}` : null;
}
