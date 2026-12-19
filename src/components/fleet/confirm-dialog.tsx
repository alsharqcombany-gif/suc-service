"use client";

import { useCallback, useId, useRef, useState, type ReactNode } from "react";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, CheckIcon, TrashIcon, WarningIcon } from "@/components/fleet/modal-icons";

export type ConfirmOptions = Readonly<{
  title: string;
  message?: string;
  /** Label of the action button. */
  confirmLabel: string;
  cancelLabel: string;
  /** danger: deleting, hiding, deactivating, cancelling work (red button, warning tile). */
  tone?: "danger" | "brand";
  /** Icon for the action button and the header tile; defaults to a trash can (danger) or a check mark. */
  icon?: ReactNode;
}>;

/**
 * The standard confirmation dialog, in place of the browser's `window.confirm`:
 * `const [confirm, confirmNode] = useConfirm()`, render `confirmNode`, then
 * `if (!(await confirm({ … }))) return;`. Cancel, Escape and the backdrop answer "no".
 */
export function useConfirm(): [(options: ConfirmOptions) => Promise<boolean>, ReactNode] {
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  // Unique per hook: a page may hold several confirmation dialogs.
  const titleId = `confirm-dialog-title-${useId()}`;
  const resolver = useRef<((value: boolean) => void) | null>(null);

  const confirm = useCallback((next: ConfirmOptions) => {
    resolver.current?.(false);
    setOptions(next);
    return new Promise<boolean>((resolve) => { resolver.current = resolve; });
  }, []);

  function answer(value: boolean) {
    resolver.current?.(value);
    resolver.current = null;
    setOptions(null);
  }

  const danger = (options?.tone ?? "danger") === "danger";
  const actionIcon = options?.icon ?? (danger ? <TrashIcon /> : <CheckIcon />);
  const node = (
    <FleetModal
      open={options !== null}
      onClose={() => answer(false)}
      titleId={titleId}
      title={options?.title ?? ""}
      description={options?.message}
      icon={danger ? <WarningIcon /> : actionIcon}
      tone={danger ? "danger" : "brand"}
      className="confirm"
    >
      {options ? (
        <ModalActions>
          <button type="button" className={`btn ${danger ? "danger" : "primary"}`} onClick={() => answer(true)} autoFocus>{actionIcon}{options.confirmLabel}</button>
          <button type="button" className="btn secondary" onClick={() => answer(false)}><CancelIcon />{options.cancelLabel}</button>
        </ModalActions>
      ) : null}
    </FleetModal>
  );
  return [confirm, node];
}
