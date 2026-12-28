import type { RegistrationQueueResult } from "@/features/registration/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { AccountReviewControls } from "./account-review-controls";
import { SAUDI_TIME_ZONE } from "@/components/fleet/format";
import { FocusRow } from "@/components/layout/focus-target";

type Props = Readonly<{ locale: Locale; messages: Messages; result: RegistrationQueueResult }>;

/** Registration requests awaiting review. Rendered only for `accounts:review`; the data loader and the actions re-check it. */
export function AccountRequestsPanel({ locale, messages, result }: Props) {
  const copy = messages.accountReview;
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: SAUDI_TIME_ZONE });

  return (
    <div className="account-requests-content">
      {!result.ok ? (
        <p className="notice tone-danger" role="alert">{result.reason === "forbidden" ? copy.errors.forbidden : result.reason === "notConfigured" ? copy.notConfigured : copy.unavailable}</p>
      ) : result.requests.length === 0 ? (
        <div className="empty-state centered"><strong>{copy.empty}</strong></div>
      ) : (
        <div className="table-scroll table-cards">
          <table style={{ "--table-min-width": "1100px" } as React.CSSProperties}>
            <caption className="sr-only">{copy.title}</caption>
            <thead>
              <tr>
                <th scope="col">{copy.name}</th>
                <th scope="col">{copy.username}</th>
                <th scope="col">{copy.contact}</th>
                <th scope="col">{copy.requestedRole}</th>
                <th scope="col">{copy.requestedAt}</th>
                <th scope="col">{copy.decision}</th>
              </tr>
            </thead>
            <tbody>
              {result.requests.map((request) => (
                <FocusRow as="tr" param="request" id={request.id} key={request.id}>
                  <td className="cell-primary"><strong>{request.fullName}</strong></td>
                  <td dir="ltr" data-label={copy.username}>{request.username}</td>
                  <td className="cell-primary" dir="ltr" data-label={copy.contact}>
                    {request.email && <span>{request.email}</span>}
                    {request.phone && <small className="num">{request.phone}</small>}
                  </td>
                  <td data-label={copy.requestedRole}>{messages.navigation.roles[request.requestedRole]}</td>
                  <td className="num" data-label={copy.requestedAt}>{dateFormat.format(new Date(request.requestedAt))}</td>
                  <td className="wrap cell-wide" data-label={copy.decision}>
                    {request.inProgress ? (
                      <span className="status tone-info">{copy.inProgress}</span>
                    ) : (
                      <AccountReviewControls locale={locale} requestId={request.id} requestedRole={request.requestedRole} messages={messages} />
                    )}
                  </td>
                </FocusRow>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
