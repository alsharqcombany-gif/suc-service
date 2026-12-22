"use server";

import { authorize } from "@/features/auth/session";
import { isContactId, parseForwardTargets, type CommunicationError, type CommunicationMessage } from "./model";
import { errorFromStore, forwardToContacts, reportCommunicationError } from "./server";

export type ForwardResult = Readonly<{ ok: true; sent: { contactId: string; message: CommunicationMessage }[] } | { ok: false; error: CommunicationError }>;

/** Forwards one message of the conversation with `fromContactId` (or of the group `fromGroup`) to up to FORWARD_MAX_CONTACTS contacts. */
export async function forwardCommunicationMessage(fromContactId: unknown, messageId: unknown, contactIds: unknown, fromGroup = false): Promise<ForwardResult> {
  const auth = await authorize("communications:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  const targets = parseForwardTargets(contactIds);
  if (!isContactId(fromContactId) || !isContactId(messageId) || !targets || targets.includes(auth.user.id)) return { ok: false, error: "invalid" };
  try {
    const sent = await forwardToContacts(auth.user.id, { kind: fromGroup === true ? "group" : "direct", id: fromContactId }, messageId, targets);
    if (sent === null) return { ok: false, error: "invalid" };
    return sent.length > 0 ? { ok: true, sent } : { ok: false, error: "failed" };
  } catch (error) {
    reportCommunicationError("forward", error);
    return { ok: false, error: errorFromStore(error) };
  }
}
