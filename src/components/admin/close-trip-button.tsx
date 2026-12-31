"use client";

import { useState, useTransition } from "react";
import { useRouter } from "@/components/offline/router";
import { fill } from "@/components/fleet/format";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { StopIcon } from "@/components/fleet/modal-icons";
import { useToast } from "@/components/fleet/toast";
import { useViewOnly } from "@/components/layout/view-only";
import { closeLongTrip } from "@/features/tracking/actions";
import { TRACKING_CONFIG } from "@/features/tracking/config";
import type { Messages } from "@/i18n/types";

/**
 * Closes another person's trip that has been open for more than 3 hours (Follow-up, `trips:close`;
 * user request 2026-12-20). Render it only for callers who hold the permission; the server checks again.
 */
export function CloseTripButton({ messages, tripId, onClosed }: Readonly<{ messages: Messages; tripId: string; onClosed?: () => void }>) {
  const copy = messages.operations.closeTrip;
  const hours = TRACKING_CONFIG.staleTripHours;
  const router = useRouter();
  const toast = useToast();
  const viewOnly = useViewOnly();
  const [confirm, confirmNode] = useConfirm();
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  if (viewOnly) return null;

  async function close() {
    if (!(await confirm({ title: copy.title, message: fill(copy.message, { hours }), confirmLabel: copy.button, cancelLabel: messages.fleet.common.close, icon: <StopIcon /> }))) return;
    startTransition(async () => {
      const result = await closeLongTrip(tripId).catch(() => ({ ok: false as const, error: "failed" as const }));
      setError(result.ok ? null : fill(copy.errors[result.error], { hours }));
      if (result.ok) toast.show(copy.closed);
      if (result.ok || result.error === "ended") onClosed?.();
      router.refresh();
    });
  }

  return (
    <>
      <button type="button" className="btn danger sm" onClick={() => void close()} disabled={pending} aria-busy={pending || undefined}><StopIcon />{copy.button}</button>
      {error ? <small className="notice tone-danger" role="alert">{error}</small> : null}
      {confirmNode}
      {toast.node}
    </>
  );
}
