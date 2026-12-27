"use client";

import { useActionState, useEffect, useRef } from "react";
import { keepForm } from "@/components/layout/keep-form";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { BanIcon } from "@/components/fleet/modal-icons";
import { ASSIGNABLE_ROLES, type RequestableRole } from "@/features/auth/accounts";
import { reviewRegistrationRequest } from "@/features/registration/actions";
import { refreshNavBadges } from "@/components/layout/nav-badges";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{
  locale: Locale;
  requestId: string;
  requestedRole: RequestableRole;
  messages: Messages;
}>;

/**
 * Approve/reject controls for one registration request. The role list offers
 * requestable roles only; the server validates the chosen role and re-checks
 * `accounts:review` on submit.
 */
export function AccountReviewControls({ locale, requestId, requestedRole, messages }: Props) {
  const copy = messages.accountReview;
  const [state, action, pending] = useActionState(keepForm(reviewRegistrationRequest, () => ({ error: "failed" as const })), undefined);
  const [confirm, confirmNode] = useConfirm();
  // Set once the reject confirmation was accepted, so the re-submitted form goes through.
  const rejectConfirmed = useRef(false);
  // A decided request leaves the sidebar's Notifications count at once.
  const done = state?.done;
  useEffect(() => { if (done) refreshNavBadges(); }, [done]);

  if (state?.done) {
    return <p className="notice tone-success" role="status">{state.done === "approved" ? copy.approved : copy.rejected}</p>;
  }

  return (
    <form
      className="account-review-form"
      action={action}
      onSubmit={(event) => {
        const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        if (submitter?.value !== "reject") return;
        if (rejectConfirmed.current) {
          rejectConfirmed.current = false;
          return;
        }
        event.preventDefault();
        const form = event.currentTarget;
        void confirm({ title: copy.reject, message: copy.rejectConfirm, confirmLabel: copy.reject, cancelLabel: messages.fleet.common.cancel, icon: <BanIcon /> }).then((yes) => {
          if (!yes) return;
          rejectConfirmed.current = true;
          form.requestSubmit(submitter);
        });
      }}
    >
      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="requestId" value={requestId} />
      <select className="input" name="role" defaultValue={requestedRole} aria-label={copy.assignRole} required>
        {ASSIGNABLE_ROLES.map((role) => (
          <option key={role} value={role}>{messages.navigation.roles[role]}</option>
        ))}
      </select>
      <button className="btn primary compact" type="submit" name="action" value="approve" disabled={pending} aria-busy={pending || undefined}>{copy.approve}</button>
      <button className="btn danger compact" type="submit" name="action" value="reject" disabled={pending}>{copy.reject}</button>
      {state?.error && <p className="notice tone-danger" role="alert">{copy.errors[state.error]}</p>}
      {confirmNode}
    </form>
  );
}
