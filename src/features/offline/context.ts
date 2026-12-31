import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * What the app's own functions need to know while they apply an operation that was recorded on a device
 * (`handlers.ts`). Outside of that there is no context and they behave as they always did: the server's
 * time, new random ids, new file names.
 */
export type SyncContext = Readonly<{
  opId: string;
  /** When the person did it, on the server's clock; the present when it arrived at once. */
  at: number;
  /** It was recorded without a connection. */
  late: boolean;
  /** An earlier request already began to apply it: look for what it left before writing. */
  replay: boolean;
  /** How far the device's clock is behind the server's (ms), for the times inside an operation. */
  skew: number;
  /** When the first request with it arrived. */
  firstAt: string;
}>;

const storage = new AsyncLocalStorage<SyncContext>();

export const runInSync = <T>(context: SyncContext, work: () => Promise<T>): Promise<T> => storage.run(context, work);
export const syncContext = (): SyncContext | null => storage.getStore() ?? null;

/** The time of what is being recorded: when the person did it, or now. */
export const eventNow = (): number => storage.getStore()?.at ?? Date.now();

/** The id of a record made by an operation from a device is the operation's own, so sending it again never makes a second one. */
export const recordId = (): { id?: string } => {
  const context = storage.getStore();
  return context ? { id: context.opId } : {};
};
/** The record an earlier request with this operation already made, when inserting it was refused as a duplicate. */
export const storedEarlier = (code: string | undefined): string | null => {
  const context = storage.getStore();
  return context?.replay && code === "23505" ? context.opId : null;
};

/** A file's name: the same for the same operation, so a repeated upload finds the first one. */
export function fileKey(part = ""): string {
  const context = storage.getStore();
  if (!context) return randomUUID();
  return part ? derivedId(context.opId, part) : context.opId;
}

/** An id that always follows from the operation's. */
export function derivedId(opId: string, part: string): string {
  const hex = createHash("sha256").update(`${opId}:${part}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/**
 * Uploads a file. For an operation from a device the file may be there already (the answer was lost), and it is
 * checked to be stored in full before anything refers to it. Returns the error's name, or null.
 */
export async function putFile(client: SupabaseClient, bucket: string, path: string, bytes: Uint8Array, contentType: string): Promise<string | null> {
  const files = client.storage.from(bucket);
  const { error } = await files.upload(path, bytes, { contentType, upsert: false });
  if (!syncContext()) return error ? error.name : null;
  if (error && (error as { statusCode?: string }).statusCode !== "409" && !/exist/i.test(error.message)) return error.name;
  const stored = await files.info(path);
  if (stored.error || !stored.data) return stored.error?.name ?? "missing";
  if (stored.data.size === bytes.byteLength) return null;
  // An upload that broke off: nothing refers to it yet.
  const again = await files.upload(path, bytes, { contentType, upsert: true });
  return again.error ? again.error.name : null;
}

/**
 * Takes back a file whose record was refused. Not for an operation from a device: a write that seemed to fail may
 * have been stored after all, and the next attempt uses the same file.
 */
export async function takeBackFile(client: SupabaseClient, bucket: string, path: string): Promise<void> {
  if (syncContext()) return;
  await client.storage.from(bucket).remove([path]);
}
