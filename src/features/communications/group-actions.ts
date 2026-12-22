"use server";

import { authorize } from "@/features/auth/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  GROUP_MAX_MEMBERS, isContactId, parseGroupName, parseMessageBody,
  type CommunicationError, type GroupCandidate, type GroupMember,
} from "./model";
import { fetchGroupCandidates, fetchGroupMembers } from "./groups";
import { CommunicationStoreError, errorFromStore, reportCommunicationError } from "./server";

/**
 * Group management, Admin moderation and the personal archive (migrations 20261222210000 and 20261223100000).
 * Every call runs with the signed-in session; the database decides (Admin only for making and managing
 * groups and for editing or deleting messages, membership and reach checked again each time). The checks
 * here only refuse early: not while viewing another account, and Admin-only actions for other roles.
 */

export type GroupActionResult<T = null> = Readonly<{ ok: true; value: T } | { ok: false; error: CommunicationError }>;

type Client = Awaited<ReturnType<typeof createSupabaseServerClient>>;

async function run<T>(source: string, adminOnly: boolean, task: (client: Client) => Promise<T>): Promise<GroupActionResult<T>> {
  const auth = await authorize("communications:manage");
  if (!auth.ok || auth.user.viewedBy) return { ok: false, error: "forbidden" };
  if (adminOnly && auth.user.role !== "admin") return { ok: false, error: "forbidden" };
  try {
    return { ok: true, value: await task(await createSupabaseServerClient()) };
  } catch (error) {
    reportCommunicationError(source, error);
    return { ok: false, error: errorFromStore(error) };
  }
}

async function rpc(client: Client, name: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await client.rpc(name, args);
  if (error) throw new CommunicationStoreError(name, error.code);
  return data;
}

const ids = (value: unknown, max: number): string[] | null => {
  if (!Array.isArray(value) || value.length > max || !value.every(isContactId)) return null;
  return [...new Set(value.map((id) => id.toLowerCase()))];
};

const invalid = { ok: false, error: "invalid" } as const;

export async function createChatGroup(name: unknown, branchId: unknown, memberIds: unknown): Promise<GroupActionResult<string>> {
  const groupName = parseGroupName(name);
  const members = ids(memberIds, GROUP_MAX_MEMBERS - 1);
  if (!groupName || !isContactId(branchId) || !members || members.length === 0) return invalid;
  return run("groupCreate", true, async (client) => String(await rpc(client, "chat_group_create", { p_name: groupName, p_branch: branchId, p_members: members })));
}

/** Who may be added: to a new group of `branchId` next to `selected`, or to the group `groupId`. */
export async function chatGroupCandidates(branchId: unknown, groupId: unknown, selected: unknown): Promise<GroupActionResult<GroupCandidate[]>> {
  const chosen = ids(selected ?? [], GROUP_MAX_MEMBERS);
  if (!chosen || (groupId !== null && !isContactId(groupId)) || (groupId === null && !isContactId(branchId))) return invalid;
  return run("groupCandidates", true, (client) => fetchGroupCandidates(client, isContactId(branchId) ? branchId : null, groupId, chosen));
}

export async function chatGroupMembers(groupId: unknown): Promise<GroupActionResult<GroupMember[]>> {
  if (!isContactId(groupId)) return invalid;
  return run("groupMembers", false, (client) => fetchGroupMembers(client, groupId));
}

export async function joinChatGroup(groupId: unknown): Promise<GroupActionResult> {
  if (!isContactId(groupId)) return invalid;
  return run("groupJoin", true, async (client) => { await rpc(client, "chat_group_join", { p_group: groupId }); return null; });
}

export async function leaveChatGroup(groupId: unknown): Promise<GroupActionResult> {
  if (!isContactId(groupId)) return invalid;
  return run("groupLeave", false, async (client) => { await rpc(client, "chat_group_leave", { p_group: groupId }); return null; });
}

export async function addChatGroupMembers(groupId: unknown, memberIds: unknown): Promise<GroupActionResult> {
  const members = ids(memberIds, GROUP_MAX_MEMBERS);
  if (!isContactId(groupId) || !members || members.length === 0) return invalid;
  return run("groupAdd", true, async (client) => { await rpc(client, "chat_group_add_members", { p_group: groupId, p_members: members }); return null; });
}

export async function removeChatGroupMember(groupId: unknown, memberId: unknown): Promise<GroupActionResult> {
  if (!isContactId(groupId) || !isContactId(memberId)) return invalid;
  return run("groupRemove", true, async (client) => { await rpc(client, "chat_group_remove_member", { p_group: groupId, p_member: memberId }); return null; });
}

export async function renameChatGroup(groupId: unknown, name: unknown): Promise<GroupActionResult> {
  const groupName = parseGroupName(name);
  if (!isContactId(groupId) || !groupName) return invalid;
  return run("groupRename", true, async (client) => { await rpc(client, "chat_group_rename", { p_group: groupId, p_name: groupName }); return null; });
}

/** Closes the group for everyone (read-only, kept). */
export async function closeChatGroup(groupId: unknown): Promise<GroupActionResult> {
  if (!isContactId(groupId)) return invalid;
  return run("groupClose", true, async (client) => { await rpc(client, "chat_group_archive", { p_group: groupId }); return null; });
}

/** Admin only: replaces a message's text (direct chat or group); the previous text is kept for the audit. */
export async function editChatMessage(group: unknown, messageId: unknown, body: unknown): Promise<GroupActionResult> {
  const text = parseMessageBody(body);
  if (!isContactId(messageId) || text === null) return invalid;
  return run("messageEdit", true, async (client) => {
    await rpc(client, group === true ? "chat_group_edit_message" : "admin_communication_edit_message", { p_message: messageId, p_body: text });
    return null;
  });
}

/** Admin only: deletes a message for everyone (soft: kept for the audit). */
export async function deleteChatMessage(group: unknown, messageId: unknown): Promise<GroupActionResult> {
  if (!isContactId(messageId)) return invalid;
  return run("messageDelete", true, async (client) => {
    await rpc(client, group === true ? "chat_group_delete_message" : "admin_communication_delete_message", { p_message: messageId });
    return null;
  });
}

/** The reader's own archive: `chatId` a contact or a group. */
/** Pins a chat to the top of the reader's own list, or unpins it (2026-12-22). */
export async function setChatPinned(chatId: unknown, pinned: unknown): Promise<GroupActionResult> {
  if (!isContactId(chatId) || typeof pinned !== "boolean") return invalid;
  return run("pin", false, async (client) => { await rpc(client, "chat_pin_set", { p_id: chatId, p_pinned: pinned }); return null; });
}

export async function setChatArchived(chatId: unknown, archived: unknown): Promise<GroupActionResult> {
  if (!isContactId(chatId) || typeof archived !== "boolean") return invalid;
  return run("archive", false, async (client) => { await rpc(client, "chat_archive_set", { p_id: chatId, p_archived: archived }); return null; });
}
