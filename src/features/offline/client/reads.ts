"use client";

import { isOnline } from "./connection";
import { readMeta, writeMeta } from "./db";
import { keeper } from "./engine";

/**
 * What a page read from the server after it opened (a branch's detail, a trip's route), as it was last shown: read again
 * without a connection. The newest few, removed at sign-out.
 */

const KEEP = 60;
type Entry = Readonly<{ key: string; at: number }>;
const listKey = (userId: string) => `reads:${userId}`;
const valueKey = (userId: string, key: string) => `read:${userId}:${key}`;

async function keep(userId: string, key: string, value: unknown): Promise<void> {
  await writeMeta(valueKey(userId, key), value);
  const list = [{ key, at: Date.now() }, ...(await readMeta<readonly Entry[]>(listKey(userId)) ?? []).filter((entry) => entry.key !== key)];
  await writeMeta(listKey(userId), list.slice(0, KEEP));
  for (const old of list.slice(KEEP)) await writeMeta(valueKey(userId, old.key), undefined);
}

/** `read` with a connection; without one, or when it gets no answer, what it last answered here. `key`: what is asked, with its parameters. */
export async function readOrKept<T extends Readonly<{ ok: boolean }> | null>(key: string, read: () => Promise<T>): Promise<T> {
  const userId = keeper();
  if (!userId) return read();
  const kept = () => readMeta<T>(valueKey(userId, key)).catch(() => undefined);
  if (!isOnline()) {
    const here = await kept();
    if (here) return here;
    throw new Error("not on this device");
  }
  try {
    const value = await read();
    if (value?.ok) void keep(userId, key, value).catch(() => {});
    return value;
  } catch (error) {
    const here = await kept();
    if (here) return here;
    throw error;
  }
}

export async function forgetReads(userId: string): Promise<void> {
  for (const { key } of await readMeta<readonly Entry[]>(listKey(userId)) ?? []) await writeMeta(valueKey(userId, key), undefined);
  await writeMeta(listKey(userId), []);
}
