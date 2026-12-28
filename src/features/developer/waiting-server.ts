import "server-only";
import { listRecoveryRequests } from "@/features/auth/recovery-server";
import { getRegistrationService } from "@/features/registration/server";
import { loadTicketsToAnswer, supportActorOf } from "@/features/support/server";
import { isSystemRoleKey } from "@/lib/roles";
import { loadSystemEvents } from "./events-server";
import { sortWaiting, waitingItem, waitingProblems, type DeveloperWaiting, type WaitingItem, type WaitingKind } from "./waiting";

/**
 * Everything that waits for the Developer. Callers verify the Developer account; this is read every minute, so it does
 * not go through `authorize`, which writes each check in the audit log. Never rejects: a part that fails is left out
 * and the list says it is incomplete.
 */
export async function loadDeveloperWaiting(developer: { id: string }): Promise<DeveloperWaiting> {
  const read = (kind: WaitingKind, load: () => Promise<WaitingItem[]>) => load().catch((error: unknown) => {
    console.error(JSON.stringify({ level: "error", source: `developer-waiting:${kind}`, message: error instanceof Error ? error.message.slice(0, 200) : "unknown" }));
    return null;
  });
  const parts = await Promise.all([
    read("recovery", async () => {
      const requests = await listRecoveryRequests();
      if (!requests) throw new Error("recovery requests could not be read");
      // Once a code is made, the next step is the person's.
      return requests.filter((request) => !request.codeUntil).map((request) => waitingItem({ kind: "recovery", id: request.id, at: request.askedAt, name: request.name, role: request.role }));
    }),
    read("ticket", async () => (await loadTicketsToAnswer(supportActorOf({ id: developer.id, role: "developer" }))).map((ticket) => waitingItem({
      kind: "ticket", id: ticket.id, at: ticket.activityAt, name: ticket.createdByName, role: ticket.createdByRole && isSystemRoleKey(ticket.createdByRole) ? ticket.createdByRole : null, subject: ticket.subject, number: ticket.number,
    }))),
    read("registration", async () => (await getRegistrationService().listPending()).filter((request) => !request.inProgress)
      .map((request) => waitingItem({ kind: "registration", id: request.id, at: request.requestedAt, name: request.fullName, role: request.requestedRole }))),
    read("problem", async () => waitingProblems((await loadSystemEvents()).open)),
  ]);
  return { items: sortWaiting(parts.flatMap((part) => part ?? [])), incomplete: parts.includes(null) };
}
