"use client";

import type { CommunicationMessage } from "@/features/communications/model";
import { readMeta, writeMeta } from "./db";

/** The conversations opened last, readable without a connection. Text only, a few of them, removed at sign-out. */

const KEEP_CHATS = 20;
const KEEP_MESSAGES = 40;
const keyOf = (userId: string) => `threads:${userId}`;
type Kept = Readonly<{ id: string; messages: readonly CommunicationMessage[]; names: Readonly<Record<string, string>> }>;

export async function keepThread(userId: string, id: string, messages: readonly CommunicationMessage[], names: Readonly<Record<string, string>> = {}): Promise<void> {
  const kept = await readMeta<readonly Kept[]>(keyOf(userId)) ?? [];
  // A file's address stops working within the hour, so it is not kept.
  const last = messages.slice(-KEEP_MESSAGES).map((message) => (message.attachment ? { ...message, attachment: { ...message.attachment, url: null } } : message));
  await writeMeta(keyOf(userId), [{ id, messages: last, names }, ...kept.filter((thread) => thread.id !== id)].slice(0, KEEP_CHATS));
}
export async function threadHere(userId: string, id: string): Promise<Kept | null> {
  return (await readMeta<readonly Kept[]>(keyOf(userId)))?.find((thread) => thread.id === id) ?? null;
}
export const forgetThreads = (userId: string) => writeMeta(keyOf(userId), []);
