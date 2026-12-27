"use client";

import type { OfflineOp } from "../model";
import { readFile } from "./db";

const escape = (text: string) => text.replace(/[&<>"]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;" })[char]!);
const asDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(blob);
});

/** One file with everything an operation holds (what was written, its photos and recordings), to open anywhere. */
export async function saveCopy(op: OfflineOp, name: string, locale: string): Promise<void> {
  const files = await Promise.all(op.files.map(async (file) => {
    const blob = await readFile(op.id, file.id);
    if (!blob) return "";
    const url = await asDataUrl(blob);
    return file.type.startsWith("image/") ? `<p><img src="${url}" style="max-width:100%"></p>` : file.type.startsWith("audio/") ? `<p><audio controls src="${url}"></audio></p>` : `<p><a download="${escape(file.name)}" href="${url}">${escape(file.name)}</a></p>`;
  }));
  const title = escape(`${name}${op.label ? ` · ${op.label}` : ""}`);
  const html = `<!doctype html><html lang="${locale}" dir="auto"><meta charset="utf-8"><title>${title}</title><body style="font:16px/1.7 sans-serif;max-width:760px;margin:24px auto;padding:0 16px"><h1>${title}</h1><p>${escape(new Date(op.capturedAt).toISOString())}</p><pre style="white-space:pre-wrap">${escape(JSON.stringify(op.payload, null, 2))}</pre>${files.join("")}</body></html>`;
  const url = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `suc-${op.kind}-${op.id.slice(0, 8)}.html`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
