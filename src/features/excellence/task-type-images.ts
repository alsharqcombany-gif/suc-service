import "server-only";
import { randomUUID } from "node:crypto";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { detectStoredImage } from "@/features/photos/model";
import type { TaskType } from "@/features/work/model";
import { TASK_TYPE_IMAGE_MAX_BYTES, type TaskTypeImageError } from "./model";

/**
 * The image the Admin uploads for a task type (`worker_task_types.image_path`,
 * private bucket `task-type-images`, migration 20261221150000). Callers of the
 * write functions authorize `evaluations:manage`.
 */

const BUCKET = "task-type-images";
/** Longer than the photo URLs (5 minutes): a form left open must still show its icons. */
const SIGNED_URL_SECONDS = 12 * 60 * 60;

function report(source: string, code: string | undefined) {
  console.error(JSON.stringify({ level: "error", source: `excellence:${source}`, code: code ?? "unknown" }));
}

/** Signed image URL per task type. Decorative: a failure is reported and gives no images, never an error. */
export async function loadTaskTypeImages(): Promise<ReadonlyMap<TaskType, string>> {
  const none = new Map<TaskType, string>();
  try {
    const client = createSupabaseAdminClient();
    const { data, error } = await client.from("worker_task_types").select("key,image_path").not("image_path", "is", null).limit(500);
    if (error) {
      report("typeImages", error.code);
      return none;
    }
    const rows = (data ?? []) as { key: TaskType; image_path: string }[];
    if (rows.length === 0) return none;
    const signed = await client.storage.from(BUCKET).createSignedUrls(rows.map((row) => row.image_path), SIGNED_URL_SECONDS);
    if (signed.error) {
      report("typeImageUrls", signed.error.name);
      return none;
    }
    const urls = new Map(signed.data.map((item) => [item.path, item.signedUrl]));
    return new Map(rows.flatMap((row) => {
      const url = urls.get(row.image_path);
      return url ? [[row.key, url] as const] : [];
    }));
  } catch (error) {
    report("typeImages", error instanceof Error ? error.name : undefined);
    return none;
  }
}

type ImageResult = { ok: true } | { ok: false; error: TaskTypeImageError };

/**
 * Sets (JPEG bytes) or removes (null) a type's image. The new file is stored
 * first and the replaced one deleted last, so the row never names a missing file.
 */
export async function setTaskTypeImage(adminId: string, taskType: TaskType, bytes: Uint8Array | null): Promise<ImageResult> {
  if (bytes && bytes.byteLength > TASK_TYPE_IMAGE_MAX_BYTES) return { ok: false, error: "imageTooLarge" };
  if (bytes && !detectStoredImage(bytes)) return { ok: false, error: "invalidImage" };

  const client = createSupabaseAdminClient();
  const current = await client.from("worker_task_types").select("image_path").eq("key", taskType).maybeSingle();
  if (current.error) throw new Error(`task type image read failed (${current.error.code})`);
  if (!current.data) return { ok: false, error: "notFound" };
  const previous = (current.data as { image_path: string | null }).image_path;

  const path = bytes ? `${taskType}/${randomUUID()}.jpg` : null;
  if (bytes && path) {
    const upload = await client.storage.from(BUCKET).upload(path, bytes, { contentType: "image/jpeg", upsert: false });
    if (upload.error) throw new Error(`task type image upload failed (${upload.error.name})`);
  }
  const saved = await client.from("worker_task_types").update({ image_path: path, updated_by: adminId }).eq("key", taskType).select("key");
  if (saved.error || (saved.data ?? []).length === 0) {
    if (path) await removeTaskTypeImageFile(path);
    if (saved.error) throw new Error(`task type image save failed (${saved.error.code})`);
    return { ok: false, error: "notFound" };
  }
  if (previous) await removeTaskTypeImageFile(previous);
  return { ok: true };
}

/** Deletes a file no type uses any more; a failure only leaves an orphan file. */
export async function removeTaskTypeImageFile(path: string): Promise<void> {
  const { error } = await createSupabaseAdminClient().storage.from(BUCKET).remove([path]);
  if (error) report("typeImageRemove", error.name);
}
