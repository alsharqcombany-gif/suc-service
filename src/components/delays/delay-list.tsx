"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { fill, formatters } from "@/components/fleet/format";
import { decideCardExtension, type DelayActionResult } from "@/features/delays/actions";
import type { Delay, ExtensionRequest } from "@/features/delays/model";
import { cardCode } from "@/features/maintenance/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { ExtensionRow, LEVEL_TONE } from "./card-delay-panel";

/** Whose dashboard: where items link to (Admin: the branch vehicle page; Follow-up: the read-only card). */
export type DelayLinks = "admin" | "followup";

function delayHref(links: DelayLinks, delay: Delay): string | null {
  if (delay.kind === "road") return "/trips";
  if (links === "followup") return delay.cardId ? `/cards/${encodeURIComponent(delay.cardId)}` : null;
  return delay.branchId && delay.vehicleId ? `/branches/${encodeURIComponent(delay.branchId)}/vehicles/${encodeURIComponent(delay.vehicleId)}` : null;
}

/** Open delays (dashboards): what, where, who is responsible, the recorded reason, and the level reached. */
export function DelayList({ locale, messages, delays, now, links, id }: Readonly<{
  locale: Locale;
  messages: Messages;
  delays: readonly Delay[];
  now: number;
  links: DelayLinks;
  id?: string;
}>) {
  const copy = messages.delays;
  const format = formatters(locale);
  return (
    <ul className="admin-escalation-list" id={id}>
      {delays.map((delay) => {
        const code = delay.cardNumber !== null ? cardCode(delay.cardNumber) : null;
        const href = delayHref(links, delay);
        const body = (
          <>
            <strong>{code ? <><bdi>{code}</bdi> · </> : null}<bdi>{delay.plate ?? "—"}</bdi> — {copy.types[delay.type]}</strong>
            <small>
              {[delay.branchName, delay.responsible ? fill(copy.panel.responsible, { name: delay.responsible }) : copy.panel.noResponsible].filter(Boolean).join(" · ")}
            </small>
            <small>{copy.panel.reason}: {delay.reason ?? copy.panel.noReason}{delay.paused ? ` · ${copy.dashboard.extensionAwaiting}` : ""}</small>
          </>
        );
        return (
          <li key={delay.id}>
            {href ? <Link href={href} aria-label={code ? fill(copy.dashboard.openCard, { code }) : undefined}>{body}</Link> : <div>{body}</div>}
            <span className={`status sm ${LEVEL_TONE[delay.level]}`} title={fill(copy.levelLabel, { level: format.number(delay.level), who: copy.levels[delay.level] })}>
              {fill(copy.dashboard.atLevel, { level: format.number(delay.level), time: format.ago(delay.levelAt, now) })}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * Extension requests on a dashboard: approve or reject pending ones
 * (`canDecide`: Follow-up, Admin; never one's own), and reverse the latest
 * decision on a card (`canOverride`: Admin).
 */
export function ExtensionDecisions({ locale, messages, requests, viewerId, canDecide, canOverride, links }: Readonly<{
  locale: Locale;
  messages: Messages;
  requests: readonly ExtensionRequest[];
  viewerId: string;
  canDecide: boolean;
  canOverride: boolean;
  links: DelayLinks;
}>) {
  const copy = messages.delays;
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<Readonly<{ tone: "success" | "danger"; text: string }> | null>(null);
  // Only a card's latest request can be reversed; the list is newest first per status, so compare creation times.
  const latestByCard = new Map<string, ExtensionRequest>();
  for (const request of requests) {
    const current = latestByCard.get(request.cardId);
    if (!current || Date.parse(request.createdAt) > Date.parse(current.createdAt)) latestByCard.set(request.cardId, request);
  }

  function decide(request: ExtensionRequest, approve: boolean, note: string, override: boolean) {
    setFeedback(null);
    startTransition(async () => {
      const result = await decideCardExtension(request.id, approve, note, override).catch((): DelayActionResult => ({ ok: false, error: "failed" }));
      setFeedback(result.ok ? { tone: "success", text: copy.extension.decided } : { tone: "danger", text: copy.errors[result.error] });
      if (result.ok) router.refresh();
    });
  }

  return (
    <>
      {feedback ? <p className={`request-update-status tone-${feedback.tone}`} role={feedback.tone === "danger" ? "alert" : "status"}>{feedback.text}</p> : null}
      <ul className="admin-escalation-list">
        {requests.map((request) => (
          <ExtensionRow
            key={request.id}
            locale={locale}
            messages={messages}
            request={request}
            pending={pending}
            href={links === "followup" ? `/cards/${encodeURIComponent(request.cardId)}` : null}
            canDecide={canDecide && request.status === "pending" && request.requestedById !== viewerId}
            canReverse={canOverride && request.status !== "pending" && latestByCard.get(request.cardId)?.id === request.id}
            onDecide={(approve, note, override) => decide(request, approve, note, override)}
          />
        ))}
      </ul>
    </>
  );
}
