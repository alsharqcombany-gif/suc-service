"use client";

import { useActionState } from "react";
import { reviewAccount } from "@/features/auth/account-review-actions";
import { REQUESTABLE_ROLES, type RequestableRole } from "@/features/auth/accounts";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{
  locale: Locale;
  userId: string;
  requestedRole: RequestableRole | null;
  messages: Messages;
}>;

/** Approve/reject controls for one request. The server re-checks Admin permission on submit. */
export function AccountReviewControls({ locale, userId, requestedRole, messages }: Props) {
  const copy = messages.accountReview;
  const [state, action, pending] = useActionState(reviewAccount, undefined);

  if (state?.done) {
    return <p className="notice tone-success" role="status">{state.done === "approved" ? copy.approved : copy.rejected}</p>;
  }

  return (
    <form
      className="account-review-form"
      action={action}
      onSubmit={(event) => {
        const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
        if (submitter?.value === "reject" && !window.confirm(copy.rejectConfirm)) event.preventDefault();
      }}
    >
      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="userId" value={userId} />
      <select className="input" name="role" defaultValue={requestedRole ?? ""} aria-label={copy.assignRole} required>
        <option value="" disabled>{copy.assignRole}</option>
        {REQUESTABLE_ROLES.map((role) => (
          <option key={role} value={role}>{messages.navigation.roles[role]}</option>
        ))}
      </select>
      <button className="btn primary compact" type="submit" name="action" value="approve" disabled={pending}>{copy.approve}</button>
      <button className="btn danger compact" type="submit" name="action" value="reject" disabled={pending}>{copy.reject}</button>
      {state?.error && <p className="notice tone-danger" role="alert">{copy.errors[state.error]}</p>}
    </form>
  );
}
