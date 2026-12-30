import type { SystemRoleKey } from "../../lib/roles";
import { accountDisplayName } from "../auth/display-name";
import { isInternalEmail } from "../registration/model";

/** An account as `terms_overview()` lists it. */
export type ApprovalAccount = Readonly<{
  id: string;
  email: string | null;
  app_metadata: Record<string, unknown>;
  user_metadata: Record<string, unknown>;
  branch: string | null;
  /** Suspended or closed: it cannot sign in, so it cannot agree either. */
  closed: boolean;
  accepted_at: string | null;
  seen_at: string | null;
}>;

export type ApprovalRow = Readonly<{ id: string; name: string | null; username: string | null; role: SystemRoleKey; branch: string | null; acceptedAt: string | null; seenAt: string | null }>;

export type TermsApprovals = Readonly<{
  version: string;
  scope: "off" | "listed" | "all";
  /** With `listed`: how many accounts are asked now. */
  asked: number;
  agreed: readonly ApprovalRow[];
  waiting: readonly ApprovalRow[];
  /** Not counted: they cannot use the system at all. */
  left: Readonly<{ closed: number; noRole: number }>;
}>;

export function approvalsFrom(accounts: readonly ApprovalAccount[], roleOf: (account: ApprovalAccount) => SystemRoleKey | null): Pick<TermsApprovals, "agreed" | "waiting" | "left"> {
  const agreed: ApprovalRow[] = [];
  const waiting: ApprovalRow[] = [];
  const left = { closed: 0, noRole: 0 };
  for (const account of accounts) {
    if (account.closed) { left.closed += 1; continue; }
    const role = roleOf(account);
    if (!role) { left.noRole += 1; continue; }
    const username = account.app_metadata.username;
    (account.accepted_at ? agreed : waiting).push({
      id: account.id, role, branch: account.branch, acceptedAt: account.accepted_at, seenAt: account.seen_at,
      name: accountDisplayName(account),
      username: typeof username === "string" && username ? username : isInternalEmail(account.email) ? null : account.email,
    });
  }
  // The latest agreement first.
  agreed.sort((a, b) => Date.parse(b.acceptedAt!) - Date.parse(a.acceptedAt!));
  return { agreed, waiting, left };
}

/** Whole percent; never 100 while someone is missing. */
export function approvalPercent(agreed: number, total: number): number {
  return total === 0 ? 0 : Math.floor((agreed / total) * 100);
}
