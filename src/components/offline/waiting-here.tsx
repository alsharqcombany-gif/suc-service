"use client";

import { laterActionOf, type LaterAction } from "@/features/offline/later";
import { isUnsent, type OfflineOp } from "@/features/offline/model";
import type { OfflineMessages } from "@/i18n/types";
import { useOffline } from "./offline-provider";
import { OnDeviceRows } from "./on-device";

/** What an operation is called on the pages. */
export function operationName(copy: OfflineMessages, op: OfflineOp): string {
  const action = laterActionOf(op);
  return action ? copy.actions[action] : copy.kinds[op.kind];
}

/** Changes of this page that wait on the device (`nowOrLater`), above its own list: the list itself shows them once they are sent. */
export function WaitingHere({ actions, of }: Readonly<{ actions: readonly LaterAction[]; /** Only those about this record or place. */ of?: (op: OfflineOp) => boolean }>) {
  const offline = useOffline();
  if (!offline) return null;
  const waiting = offline.state.ops.filter((op) => {
    const action = laterActionOf(op);
    return action !== null && actions.includes(action) && isUnsent(op) && (of?.(op) ?? true);
  });
  return <OnDeviceRows rows={waiting.map((op) => ({ id: op.id, title: op.label ?? operationName(offline.copy, op), note: op.label ? operationName(offline.copy, op) : null }))} />;
}
