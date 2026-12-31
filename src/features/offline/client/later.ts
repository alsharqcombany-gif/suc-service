"use client";

import { isRepeatable, type LaterAction } from "../later";
import { checkConnection, isOnline } from "./connection";
import { keeper, saveOps } from "./engine";
import { sayOffline } from "./navigate";

/** Kept on the device: the page says so by itself (`sayOffline`), and must not say that it is done. */
export type Later = Readonly<{ ok: true; later: true }>;
export const isLater = (result: unknown): result is Later => (result as { later?: unknown } | null)?.later === true;

type Kept = Readonly<{ action: LaterAction; args: readonly unknown[]; /** The record it changes. */ entityId?: string | null; /** What it is about, in the person's words. */ label?: string | null }>;

/**
 * Makes a change of the page: with a connection by its own action (`now`), without one kept on the device and made by
 * the same action later (`features/offline/later.ts`). Throws as the action itself does when it cannot be kept either.
 */
export async function nowOrLater<T>(change: Kept, now: () => Promise<T>): Promise<T | Later> {
  if (isOnline() || keeper() === null) {
    try {
      return await now();
    } catch (error) {
      if (keeper() === null || !isRepeatable(change.action) || await checkConnection()) throw error;
    }
  }
  // What the action receives is what JSON can carry; anything else would arrive changed.
  const args = JSON.parse(JSON.stringify(change.args.map((value) => value ?? null))) as unknown[];
  const result = await saveOps([{ kind: "page.save", entityId: change.entityId ?? null, payload: { action: change.action, args }, label: change.label?.trim().slice(0, 80) || null }]);
  if (result.state === "refused") return { ok: false, error: result.error } as T;
  if (result.state === "full") sayOffline("full");
  if (result.state === "full" || result.state === "broken") throw new Error(`not kept: ${result.state}`);
  sayOffline("saved");
  return { ok: true, later: true };
}
