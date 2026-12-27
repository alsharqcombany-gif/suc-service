import "server-only";
import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { getAuditLogger, getAuditRequestContext } from "@/features/audit/server";
import { loadAccounts } from "@/features/auth/account-directory";
import { effectiveRoleOf } from "@/features/auth/session";
import { isBannedUntil } from "@/features/view-as/model";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { ROLE_BY_KEY, type DashboardKey, type SystemRoleKey } from "@/lib/roles";
import { ANNOUNCEMENT_ROLES, isWholeSystem, type Announcement, type AudienceCounts } from "./announcements";
import { NotificationStoreError, reportNotificationError } from "./server";

/** Announcements (user request 2026-12-27). Callers authorize `announcements:send` first. */

type Recipient = Readonly<{ id: string; role: DashboardKey }>;

/** The active accounts of these roles, never the sender. Roles are the server-held ones. */
async function recipientsOf(senderId: string, roles: readonly DashboardKey[]): Promise<Recipient[]> {
  const accounts = await loadAccounts(createSupabaseAdminClient(), { roles }).catch((error: { code?: string }) => { throw new NotificationStoreError("announcementAudience", error.code); });
  const now = Date.now();
  return accounts.flatMap((account) => {
    const role = roles.find((wanted) => wanted === effectiveRoleOf(account));
    return role && account.id !== senderId && !isBannedUntil(account.banned_until, now) ? [{ id: account.id, role }] : [];
  });
}

export async function loadAudienceCounts(senderId: string): Promise<AudienceCounts> {
  const recipients = await recipientsOf(senderId, ANNOUNCEMENT_ROLES);
  return Object.fromEntries(ANNOUNCEMENT_ROLES.map((role) => [role, recipients.filter((person) => person.role === role).length])) as AudienceCounts;
}

/** One id per form, text and person: a retry after a lost answer writes nothing new, an edited text does. */
function notificationId(senderId: string, announcement: Announcement, recipientId: string): string {
  const { requestId, title, body, priority } = announcement;
  const hex = createHash("sha256").update(JSON.stringify([senderId, requestId, title, body, priority, recipientId])).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Stores one notification per person, in one statement (all or none). Returns how many people it went to. */
export async function sendAnnouncement(sender: Readonly<{ id: string; role: SystemRoleKey }>, announcement: Announcement): Promise<number> {
  const recipients = await recipientsOf(sender.id, announcement.roles);
  if (recipients.length === 0) return 0;
  const { error } = await createSupabaseAdminClient().from("notifications").upsert(recipients.map((person) => ({
    id: notificationId(sender.id, announcement, person.id),
    recipient_id: person.id,
    category: "announcement",
    priority: announcement.priority,
    title: announcement.title,
    body: announcement.body,
  })), { onConflict: "id", ignoreDuplicates: true });
  if (error) throw new NotificationStoreError("announce", error.code);
  await recordAnnouncement(sender, announcement, recipients.length);
  return recipients.length;
}

/** Who told whom, in the audit log. It is already sent: a failure here is only reported. */
async function recordAnnouncement(sender: Readonly<{ id: string; role: SystemRoleKey }>, announcement: Announcement, recipients: number) {
  try {
    const result = await getAuditLogger().record({
      action: "notification.announcement_sent",
      actor: { type: "user", userId: sender.id, role: ROLE_BY_KEY[sender.role] },
      outcome: "success",
      metadata: { title: announcement.title, priority: announcement.priority, audience: isWholeSystem(announcement.roles) ? "all" : announcement.roles.join(","), recipients },
      request: getAuditRequestContext(await headers()),
    });
    if (result.status === "failed") throw new NotificationStoreError("announcementAudit", undefined);
  } catch (error) {
    reportNotificationError("announcementAudit", error);
  }
}
