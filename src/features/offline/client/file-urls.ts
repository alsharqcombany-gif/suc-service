"use client";

import type { OfflineOp } from "../model";
import { readFile } from "./db";

/** Addresses of files on the device, for showing them. A file is read when it is first shown, once per page. */

const urls = new Map<string, string>();
const reading = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

export const fileUrlsVersion = () => version;
export function subscribeFileUrls(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
export const fileUrl = (opId: string, fileId: string): string | null => urls.get(`${opId}/${fileId}`) ?? null;

/** Reads the files of these operations, and lets go of those no longer on the device. */
export function showFiles(ops: readonly OfflineOp[]): void {
  const wanted = new Set(ops.filter((op) => !op.filesDropped).flatMap((op) => op.files.map((file) => `${op.id}/${file.id}`)));
  for (const [key, url] of urls) if (!wanted.has(key)) { URL.revokeObjectURL(url); urls.delete(key); }
  for (const key of wanted) {
    if (urls.has(key) || reading.has(key)) continue;
    reading.add(key);
    const [opId, fileId] = key.split("/");
    void readFile(opId, fileId).then((blob) => {
      if (!blob) return;
      urls.set(key, URL.createObjectURL(blob));
      version += 1;
      listeners.forEach((listener) => listener());
    }, () => {}).finally(() => reading.delete(key));
  }
}
