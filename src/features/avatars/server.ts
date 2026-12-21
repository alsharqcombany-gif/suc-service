import "server-only";
import { randomUUID } from "node:crypto";
import { loadAccounts } from "@/features/auth/account-directory";
import { detectStoredImage } from "@/features/photos/model";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { AVATAR_MAX_BYTES, avatarPath, avatarUrlOf, avatarVersion, type AvatarError } from "./model";

const BUCKET = "profile-pictures";

export function reportAvatarError(operation: string, error: unknown): void {
  console.error(JSON.stringify({ level: "error", source: `avatars:${operation}`, message: error instanceof Error ? error.message.slice(0, 200) : undefined }));
}

/** Picture address per account, for lists whose own query does not return it. Decorative: a failure is reported and gives none. */
export async function loadAvatarUrls(ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
  if (ids.length === 0) return new Map();
  try {
    const accounts = await loadAccounts(createSupabaseAdminClient(), { ids });
    return new Map(accounts.flatMap((account) => {
      const url = avatarUrlOf(account);
      return url ? [[account.id, url] as const] : [];
    }));
  } catch (error) {
    reportAvatarError("list", error);
    return new Map();
  }
}

/** The picture's bytes, or null when there is no such file. The caller checks that the reader is signed in. */
export async function readAvatar(accountId: string, version: string): Promise<Blob | null> {
  const path = avatarPath(accountId, version);
  if (!path) return null;
  const { data, error } = await createSupabaseAdminClient().storage.from(BUCKET).download(path);
  return error ? null : data;
}

/**
 * Sets (JPEG bytes) or removes (null) the account's own picture. The new file is
 * stored first and the replaced one deleted last, so an account never names a
 * missing file. `accountId` must be the signed-in account.
 */
export async function setAvatar(accountId: string, bytes: Uint8Array | null): Promise<{ ok: true } | { ok: false; error: AvatarError }> {
  if (bytes && bytes.byteLength > AVATAR_MAX_BYTES) return { ok: false, error: "imageTooLarge" };
  if (bytes && !detectStoredImage(bytes)) return { ok: false, error: "invalidImage" };

  const client = createSupabaseAdminClient();
  const current = await client.auth.admin.getUserById(accountId);
  if (current.error || !current.data.user) throw new Error(`account read failed (${current.error?.code ?? "missing"})`);
  const previous = avatarVersion(current.data.user.app_metadata);

  const version = bytes ? randomUUID() : null;
  if (bytes && version) {
    const upload = await client.storage.from(BUCKET).upload(`${accountId}/${version}.jpg`, bytes, { contentType: "image/jpeg", upsert: false });
    if (upload.error) throw new Error(`upload failed (${upload.error.name})`);
  }
  // app_metadata keys are merged (null removes one); the role and other keys are kept.
  const saved = await client.auth.admin.updateUserById(accountId, { app_metadata: { avatar: version } });
  if (saved.error) {
    if (version) await removeFile(accountId, version);
    throw new Error(`save failed (${saved.error.code})`);
  }
  if (previous) await removeFile(accountId, previous);
  return { ok: true };
}

/** A failure only leaves an unused file (docs/operations/storage-orphans.sql lists those). */
async function removeFile(accountId: string, version: string): Promise<void> {
  const { error } = await createSupabaseAdminClient().storage.from(BUCKET).remove([`${accountId}/${version}.jpg`]);
  if (error) reportAvatarError("remove", new Error(error.name));
}
