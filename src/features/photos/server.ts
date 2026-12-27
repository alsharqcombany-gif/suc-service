import "server-only";
import { fileKey, putFile, syncContext, takeBackFile } from "@/features/offline/context";
import { serverBranchOf } from "@/features/auth/server-branch";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { isInServiceRegion } from "@/features/tracking/geo";
import { detectStoredImage, PHOTO_MAX_BYTES, type PhotoCard, type PhotoError, type UploadedPhoto } from "./model";

/**
 * Maintenance photos: private Storage bucket `maintenance-photos` plus the
 * server-only `maintenance_photos` table. Callers authorize
 * `maintenance-photos:upload` first. A Supervisor may attach photos only to
 * open cards of branches they supervise or vehicles assigned to them.
 */

const BUCKET = "maintenance-photos";
const SIGNED_URL_SECONDS = 300;

export class PhotoStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`photos ${operation} failed (${code ?? "unknown"})`);
    this.name = "PhotoStoreError";
    this.code = code;
  }
}

export function reportPhotoError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `photos:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

type CardRow = {
  id: string;
  title: string;
  status: string;
  branch_id: string;
  vehicle: { plate_number: string; supervisor_id: string | null; branch_id: string } | null;
  branch: { name: string; supervisor_id: string | null } | null;
};

const CARD_COLUMNS = "id,title,status,branch_id,vehicle:vehicles(plate_number,supervisor_id,branch_id),branch:branches(name,supervisor_id)";

/** The card's supervisor, limited to their own branch (branch isolation, 2026-12-15, same rule as `maintenance_card_in_scope`). */
function isResponsible(row: CardRow, userId: string, unrestricted: boolean, ownBranch: string | null): boolean {
  if (row.status !== "open") return false;
  if (unrestricted) return true;
  if (ownBranch === null || row.branch_id !== ownBranch || row.vehicle?.branch_id !== ownBranch) return false;
  return row.vehicle?.supervisor_id === userId || row.branch?.supervisor_id === userId;
}

/** Open cards the account may attach photos to. `unrestricted` is for the Developer support account. */
export async function loadPhotoCards(userId: string, unrestricted: boolean): Promise<PhotoCard[]> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("maintenance_cards").select(CARD_COLUMNS).eq("status", "open").order("opened_at", { ascending: false }).limit(500);
  if (error) throw new PhotoStoreError("cards", error.code);
  const ownBranch = unrestricted ? null : await serverBranchOf(client, userId);
  return ((data ?? []) as unknown as CardRow[])
    .filter((row) => isResponsible(row, userId, unrestricted, ownBranch))
    .map((row) => ({ id: row.id, title: row.title, plate: row.vehicle?.plate_number ?? null, branch: row.branch?.name ?? null }));
}

async function canUseCard(cardId: string, userId: string, unrestricted: boolean): Promise<boolean> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("maintenance_cards").select(CARD_COLUMNS).eq("id", cardId).maybeSingle();
  if (error) throw new PhotoStoreError("card", error.code);
  if (data === null) return false;
  const ownBranch = unrestricted ? null : await serverBranchOf(client, userId);
  return isResponsible(data as unknown as CardRow, userId, unrestricted, ownBranch);
}

export async function uploadMaintenancePhoto(input: {
  userId: string;
  unrestricted: boolean;
  cardId: string;
  bytes: Uint8Array;
  location: { lat: number; lng: number } | null;
}): Promise<{ ok: true; photo: UploadedPhoto } | { ok: false; error: PhotoError }> {
  if (input.bytes.byteLength === 0) return { ok: false, error: "invalidFile" };
  if (input.bytes.byteLength > PHOTO_MAX_BYTES) return { ok: false, error: "tooLarge" };
  const type = detectStoredImage(input.bytes);
  if (!type) return { ok: false, error: "invalidFile" };
  if (!(await canUseCard(input.cardId, input.userId, input.unrestricted))) return { ok: false, error: "invalidCard" };

  const client = createSupabaseAdminClient();
  const path = `${input.cardId}/${fileKey()}.${type.extension}`;
  if (syncContext()?.replay) {
    // Stored by an earlier request whose answer was lost.
    const earlier = await client.from("maintenance_photos").select("id,created_at").eq("storage_path", path).limit(1);
    if (earlier.error) throw new PhotoStoreError("earlier", earlier.error.code);
    const found = (earlier.data ?? [])[0] as { id: string; created_at: string } | undefined;
    if (found) return { ok: true, photo: { id: found.id, createdAt: found.created_at, url: null } };
  }
  const failed = await putFile(client, BUCKET, path, input.bytes, type.contentType);
  if (failed) throw new PhotoStoreError("upload", failed);

  const location = input.location && isInServiceRegion(input.location) ? input.location : null;
  const { data, error } = await client
    .from("maintenance_photos")
    .insert({
      card_id: input.cardId,
      uploaded_by: input.userId,
      storage_path: path,
      content_type: type.contentType,
      size_bytes: input.bytes.byteLength,
      latitude: location ? Math.round(location.lat * 1e6) / 1e6 : null,
      longitude: location ? Math.round(location.lng * 1e6) / 1e6 : null,
    })
    .select("id,created_at")
    .single();
  if (error || !data) {
    // Do not leave an orphaned object behind.
    await takeBackFile(client, BUCKET, path);
    throw new PhotoStoreError("record", error?.code);
  }
  const signed = await client.storage.from(BUCKET).createSignedUrl(path, SIGNED_URL_SECONDS);
  const row = data as { id: string; created_at: string };
  return { ok: true, photo: { id: row.id, createdAt: row.created_at, url: signed.data?.signedUrl ?? null } };
}

/** Recent photos of one card, with short-lived links. */
export async function listCardPhotos(cardId: string, userId: string, unrestricted: boolean): Promise<UploadedPhoto[] | null> {
  if (!(await canUseCard(cardId, userId, unrestricted))) return null;
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("maintenance_photos").select("id,storage_path,created_at").eq("card_id", cardId).order("created_at", { ascending: false }).limit(12);
  if (error) throw new PhotoStoreError("list", error.code);
  const rows = (data ?? []) as { id: string; storage_path: string; created_at: string }[];
  if (rows.length === 0) return [];
  const signed = await client.storage.from(BUCKET).createSignedUrls(rows.map((row) => row.storage_path), SIGNED_URL_SECONDS);
  const urls = new Map((signed.data ?? []).map((entry) => [entry.path, entry.signedUrl]));
  return rows.map((row) => ({ id: row.id, createdAt: row.created_at, url: urls.get(row.storage_path) ?? null }));
}

/** Latest photos taken by one account, with short-lived links (Admin trip detail; caller authorizes `tracking:manage`). */
export async function listUserPhotos(userId: string, limit = 6): Promise<UploadedPhoto[]> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("maintenance_photos").select("id,storage_path,created_at").eq("uploaded_by", userId).order("created_at", { ascending: false }).limit(limit);
  if (error) throw new PhotoStoreError("listUser", error.code);
  const rows = (data ?? []) as { id: string; storage_path: string; created_at: string }[];
  if (rows.length === 0) return [];
  const signed = await client.storage.from(BUCKET).createSignedUrls(rows.map((row) => row.storage_path), SIGNED_URL_SECONDS);
  const urls = new Map((signed.data ?? []).map((entry) => [entry.path, entry.signedUrl]));
  return rows.map((row) => ({ id: row.id, createdAt: row.created_at, url: urls.get(row.storage_path) ?? null }));
}

/**
 * Photos of one card for a viewer whose access to the card the caller has
 * already checked (maintenance card detail; open or closed cards).
 */
export async function listCardPhotosForViewer(cardId: string, limit = 24): Promise<UploadedPhoto[]> {
  const client = createSupabaseAdminClient();
  const { data, error } = await client.from("maintenance_photos").select("id,storage_path,created_at").eq("card_id", cardId).order("created_at", { ascending: false }).limit(limit);
  if (error) throw new PhotoStoreError("listViewer", error.code);
  const rows = (data ?? []) as { id: string; storage_path: string; created_at: string }[];
  if (rows.length === 0) return [];
  const signed = await client.storage.from(BUCKET).createSignedUrls(rows.map((row) => row.storage_path), SIGNED_URL_SECONDS);
  const urls = new Map((signed.data ?? []).map((entry) => [entry.path, entry.signedUrl]));
  return rows.map((row) => ({ id: row.id, createdAt: row.created_at, url: urls.get(row.storage_path) ?? null }));
}
