import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { displayNames } from "@/features/tracking/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import {
  isAttachmentKind, isGroupEvent,
  type ChatPin, type CommunicationGroup, type CommunicationMessage, type GroupCandidate, type GroupMember,
} from "./model";
import { CommunicationStoreError, reportCommunicationError, toMessages, type MessageRow } from "./server";

/**
 * Group chats (migration 20261222210000, archive flag 20261223100000). Everything goes through the
 * SECURITY DEFINER functions with the signed-in session: they check membership again on every read and send
 * (removing members who are no longer eligible), refuse a closed group, and keep groups to Admins' making.
 */

type GroupRow = {
  id: string; name: string; branch_id: string | null; branch_name: string | null; member_count: number; is_member: boolean;
  created_at: string; archived_at: string | null; last_message_at: string | null; last_message_body: string | null;
  last_message_kind: string | null; last_message_sender_id: string | null; last_message_event: string | null;
  last_message_deleted: boolean | null; unread_count: number; archived?: boolean;
};

const MISSING = new Set(["PGRST202", "42883"]);

function toGroup(row: GroupRow): CommunicationGroup {
  return {
    id: row.id,
    name: row.name,
    branchId: row.branch_id,
    branchName: row.branch_name,
    memberCount: row.member_count,
    isMember: row.is_member,
    closed: row.archived_at !== null,
    archived: row.archived === true,
    createdAt: row.created_at,
    lastMessage: row.last_message_body,
    lastMessageAt: row.last_message_at,
    lastMessageSenderId: row.last_message_sender_id,
    lastMessageKind: isAttachmentKind(row.last_message_kind) ? row.last_message_kind : null,
    lastMessageEvent: isGroupEvent(row.last_message_event) ? row.last_message_event : null,
    lastMessageDeleted: row.last_message_deleted === true,
    unreadCount: row.unread_count ?? 0,
  };
}

/** The caller's groups (`closed`: the ones closed by an Admin instead); an Admin also gets the open groups it may join. Empty before the migration. */
/** The reader's pinned chats; none when the function is not there yet (migration 20261223101000). */
export async function fetchPins(client: SupabaseClient): Promise<ChatPin[]> {
  const { data, error } = await client.rpc("chat_pins");
  if (error && MISSING.has(error.code)) return [];
  if (error) throw new CommunicationStoreError("pins", error.code);
  return ((data ?? []) as { chat_id: string | null; pinned_at: string }[])
    .filter((row): row is { chat_id: string; pinned_at: string } => row.chat_id !== null)
    .map((row) => ({ chatId: row.chat_id, pinnedAt: row.pinned_at }));
}

export async function fetchGroups(client: SupabaseClient, closed = false): Promise<CommunicationGroup[]> {
  const { data, error } = await client.rpc("chat_group_list", { p_archived: closed });
  if (error && MISSING.has(error.code)) return [];
  if (error) throw new CommunicationStoreError("groups", error.code);
  return ((data ?? []) as GroupRow[]).map(toGroup);
}

/** Names of the people the messages mention (senders and system lines), read with the service role only for ids the database returned. Decorative: a failure gives none. */
async function namesOf(rows: readonly MessageRow[]): Promise<Record<string, string>> {
  const ids = [...new Set(rows.flatMap((row) => [row.sender_id, row.event_target ?? null, row.reply_sender_id ?? null]).filter((id): id is string => typeof id === "string"))];
  if (ids.length === 0) return {};
  try {
    const people = await displayNames(createSupabaseAdminClient(), ids);
    return Object.fromEntries([...people].map(([id, person]) => [id, person.name]));
  } catch (error) {
    reportCommunicationError("groupNames", error);
    return {};
  }
}

export type GroupThread = Readonly<{ messages: CommunicationMessage[]; names: Record<string, string>; readThrough: string | null }> | null;

/** The latest messages the caller may see (from when they joined), or null when they are not a member. */
export async function readGroupMessages(client: SupabaseClient, groupId: string): Promise<GroupThread> {
  const { data, error } = await client.rpc("chat_group_messages", { p_group: groupId });
  if (error) throw new CommunicationStoreError("groupMessages", error.code);
  const result = data as { status: string; messages?: MessageRow[] } | null;
  if (result?.status !== "ok") return null;
  const rows = result.messages ?? [];
  const [messages, names] = await Promise.all([toMessages(rows), namesOf(rows)]);
  return { messages, names, readThrough: null };
}

/** What changed since `after` (new, edited or deleted messages), and up to when every member has read the caller's messages. */
export async function readGroupSince(client: SupabaseClient, groupId: string, after: string): Promise<GroupThread> {
  const { data, error } = await client.rpc("chat_group_thread_since", { p_group: groupId, p_after: after });
  if (error) throw new CommunicationStoreError("groupSince", error.code);
  const result = data as { status: string; messages?: MessageRow[]; read_through?: string | null } | null;
  if (result?.status !== "ok") return null;
  const rows = result.messages ?? [];
  const [messages, names] = await Promise.all([toMessages(rows), namesOf(rows)]);
  return { messages, names, readThrough: result.read_through ?? null };
}

export async function sendGroupText(client: SupabaseClient, groupId: string, body: string, replyTo: string | null): Promise<CommunicationMessage> {
  const { data, error } = await client.rpc("chat_group_send", { p_group: groupId, p_body: body, ...(replyTo ? { p_reply_to: replyTo } : {}) });
  if (error) throw new CommunicationStoreError("groupSend", error.code);
  if (!data) throw new CommunicationStoreError("groupSend", undefined);
  const [message] = await toMessages([data as MessageRow]);
  return message;
}

type PersonRow = { id: string; full_name: string | null; username: string | null; role: string | null; branch_id?: string | null; branch_name?: string | null; joined_at?: string };

export async function fetchGroupMembers(client: SupabaseClient, groupId: string): Promise<GroupMember[]> {
  const { data, error } = await client.rpc("chat_group_members", { p_group: groupId });
  if (error) throw new CommunicationStoreError("groupMembers", error.code);
  return ((data ?? []) as PersonRow[]).map((row) => ({ id: row.id, name: row.full_name, username: row.username, role: row.role, branchName: row.branch_name ?? null, joinedAt: row.joined_at ?? "" }));
}

/** Who an Admin may add to a new group, or to the group `groupId`: anyone not in it, of any branch (not the Developer). */
export async function fetchGroupCandidates(client: SupabaseClient, groupId: string | null): Promise<GroupCandidate[]> {
  const { data, error } = await client.rpc("chat_group_candidates", { p_group: groupId });
  if (error) throw new CommunicationStoreError("groupCandidates", error.code);
  return ((data ?? []) as PersonRow[]).map((row) => ({ id: row.id, name: row.full_name, username: row.username, role: row.role, branchId: row.branch_id ?? null, branchName: row.branch_name ?? null }));
}
