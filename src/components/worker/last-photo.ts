import { useEffect, useEffectEvent, useSyncExternalStore } from "react";

/**
 * The last photo ends the task. When the server's page takes the place of the card while that photo is on its way, the card
 * that took it can no longer end the task: the one now in its place does (found 2027-01-02).
 */
const handedOver = new Set<string>();
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => { listeners.add(listener); return () => void listeners.delete(listener); };

export function handOverLastPhoto(taskId: string) {
  handedOver.add(taskId);
  tell();
}

/** Calls `end` once for a last photo handed over, when this card shows every photo and is free. */
export function useHandedOverLastPhoto(taskId: string, ready: boolean, end: () => void) {
  const due = useSyncExternalStore(subscribe, () => handedOver.has(taskId), () => false);
  const onDue = useEffectEvent(end);
  useEffect(() => {
    if (!due || !ready) return;
    handedOver.delete(taskId);
    onDue();
    tell();
  }, [due, ready, taskId]);
}
