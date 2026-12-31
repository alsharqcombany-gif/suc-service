"use client";

import type { CommunicationMessage } from "@/features/communications/model";
import type { Feed } from "@/features/notifications/model";
import type { SupportTicketDetail } from "@/features/support/model";
import { readMeta, writeMeta } from "./db";
import { forgetReads } from "./reads";

/** The conversations and support tickets opened last and the newest notifications, readable without a connection. Text only, a few of them, removed at sign-out. */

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

const KEEP_TICKETS = 20;
const ticketsKey = (userId: string) => `tickets:${userId}`;
export async function keepTicket(userId: string, detail: SupportTicketDetail): Promise<void> {
  const kept = await readMeta<readonly SupportTicketDetail[]>(ticketsKey(userId)) ?? [];
  const last = { ...detail, attachments: detail.attachments.map((file) => ({ ...file, url: null })) };
  await writeMeta(ticketsKey(userId), [last, ...kept.filter((entry) => entry.ticket.id !== detail.ticket.id)].slice(0, KEEP_TICKETS));
}
export async function ticketHere(userId: string, id: string): Promise<SupportTicketDetail | null> {
  return (await readMeta<readonly SupportTicketDetail[]>(ticketsKey(userId)))?.find((entry) => entry.ticket.id === id) ?? null;
}

/** The notifications of the header's pop-up. */
const feedKey = (userId: string) => `feed:${userId}`;
export const keepFeed = (userId: string, feed: Feed) => writeMeta(feedKey(userId), feed);
export const feedHere = async (userId: string): Promise<Feed | null> => await readMeta<Feed | null>(feedKey(userId)) ?? null;

export const forgetRead = (userId: string) => Promise.all([writeMeta(keyOf(userId), []), writeMeta(ticketsKey(userId), []), writeMeta(feedKey(userId), null), forgetReads(userId)]);
