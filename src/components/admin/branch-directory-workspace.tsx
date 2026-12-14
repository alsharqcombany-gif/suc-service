"use client";

import { createContext, startTransition, useActionState, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Locale } from "@/i18n/config";
import { BRANCH_REGIONS, BRANCH_STATUSES, type BranchDirectoryRow, type BranchSupervisorOption, type MaintenanceCenterOption } from "@/data/branch-directory";
import { deleteBranch, saveBranch, setBranchActive, type BranchFormState } from "@/features/branches/actions";
import { supervisorTakenBy, type BranchFormError } from "@/features/branches/model";
import type { Messages } from "@/i18n/types";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { useSearchParams } from "next/navigation";
import { BranchDetailWorkspace } from "@/components/admin/branch-detail-workspace";
import { branchHref } from "@/components/admin/branch-people";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { fill } from "@/components/fleet/format";
import { ModalActions, ModalHeader } from "@/components/fleet/modal";
import { BranchIcon, CancelIcon, CheckIcon, EditIcon, PlusIcon, SaveIcon, StopIcon, TrashIcon } from "@/components/fleet/modal-icons";

type BranchDirectoryContextValue = Readonly<{
  rows: readonly BranchDirectoryRow[];
  messages: Messages;
  statusPending: boolean;
  statusError: BranchFormError | undefined;
  openAddDialog: () => void;
  openEditDialog: (branch: BranchDirectoryRow) => void;
  openBranchPage: (branch: BranchDirectoryRow) => void;
  toggleBranchActive: (branch: BranchDirectoryRow) => void | Promise<void>;
  removeBranch: (branch: BranchDirectoryRow) => void | Promise<void>;
}>;

const BranchDirectoryContext = createContext<BranchDirectoryContextValue | null>(null);

type ProviderProps = Readonly<{
  messages: Messages;
  locale: Locale;
  rows: readonly BranchDirectoryRow[];
  supervisors: readonly BranchSupervisorOption[];
  centers: readonly MaintenanceCenterOption[];
  children: ReactNode;
}>;

export function BranchDirectoryWorkspace({ messages, locale, rows, supervisors, centers, children }: ProviderProps) {
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingBranch, setEditingBranch] = useState<BranchDirectoryRow | null>(null);
  // The open branch lives in the URL (`?branch=`), so profile pages can link back to it and Back/Forward work.
  const activeBranchId = useSearchParams().get("branch");
  const [clientError, setClientError] = useState("");
  // Closes the dialog once the server confirms the save; the action revalidates the page data.
  const [saveState, saveAction, savePending] = useActionState(async (previous: BranchFormState, formData: FormData) => {
    const result = await saveBranch(previous, formData);
    if (result?.done) {
      setDialogOpen(false);
      setEditingBranch(null);
    }
    return result;
  }, undefined);
  const [toggleState, toggleAction, togglePending] = useActionState(setBranchActive, undefined);
  const [deleteState, deleteAction, deletePending] = useActionState(deleteBranch, undefined);
  const statusPending = togglePending || deletePending;
  // The row actions share one error line: the latest outcome wins.
  const statusState = (deleteState?.nonce ?? 0) > (toggleState?.nonce ?? 0) ? deleteState : toggleState;
  const [handledSaveNonce, setHandledSaveNonce] = useState<number | undefined>(undefined);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const copy = messages.branchDirectory;
  const [confirm, confirmNode] = useConfirm();
  // Rows come from the server; the detail view follows the refreshed row.
  const activeBranch = activeBranchId ? rows.find((branch) => branch.id === activeBranchId) ?? null : null;
  const saveError = saveState?.error && saveState.nonce !== handledSaveNonce ? saveState.error : undefined;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (dialogOpen && !dialog.open) {
      dialog.showModal();
      nameInputRef.current?.focus();
    }
    if (!dialogOpen && dialog.open) dialog.close();
  }, [dialogOpen]);

  function openAddDialog() {
    setEditingBranch(null);
    setClientError("");
    setHandledSaveNonce(saveState?.nonce);
    setDialogOpen(true);
  }

  function openEditDialog(branch: BranchDirectoryRow) {
    setEditingBranch(branch);
    setClientError("");
    setHandledSaveNonce(saveState?.nonce);
    setDialogOpen(true);
  }

  function openBranchPage(branch: BranchDirectoryRow) {
    window.history.pushState(null, "", branchHref(branch.id));
    window.scrollTo(0, 0);
  }

  async function toggleBranchActive(branch: BranchDirectoryRow) {
    const activate = branch.status === "inactive";
    const label = activate ? copy.activateBranch : copy.deactivateBranch;
    const confirmed = await confirm({
      title: `${label}: ${branch.name}`,
      message: activate ? copy.activateConfirm : copy.deactivateConfirm,
      confirmLabel: label,
      cancelLabel: copy.cancel,
      tone: activate ? "brand" : "danger",
      icon: activate ? <CheckIcon /> : <StopIcon />,
    });
    if (!confirmed) return;
    const formData = new FormData();
    formData.set("id", branch.id);
    formData.set("updatedAt", branch.updatedAt);
    formData.set("active", String(activate));
    formData.set("locale", locale);
    startTransition(() => toggleAction(formData));
  }

  async function removeBranch(branch: BranchDirectoryRow) {
    const confirmed = await confirm({
      title: `${copy.deleteBranch}: ${branch.name}`,
      message: copy.deleteConfirm,
      confirmLabel: copy.deleteAction,
      cancelLabel: copy.cancel,
      tone: "danger",
      icon: <TrashIcon />,
    });
    if (!confirmed) return;
    const formData = new FormData();
    formData.set("id", branch.id);
    formData.set("updatedAt", branch.updatedAt);
    formData.set("locale", locale);
    startTransition(() => deleteAction(formData));
  }

  function closeAddDialog() {
    if (savePending) return;
    setClientError("");
    setHandledSaveNonce(saveState?.nonce);
    setDialogOpen(false);
    setEditingBranch(null);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    // Quick duplicate feedback; the server and the unique index remain authoritative.
    const name = String(new FormData(event.currentTarget).get("name") ?? "").replace(/\s+/g, " ").trim().toLocaleLowerCase();
    if (rows.some((branch) => branch.id !== editingBranch?.id && branch.name.trim().toLocaleLowerCase() === name)) {
      event.preventDefault();
      setClientError(copy.duplicateBranch);
      return;
    }
    setClientError("");
  }

  // A branch led by an account that is no longer a supervisor keeps that choice visible while editing.
  const supervisorChoices = editingBranch?.supervisorId && !supervisors.some((option) => option.id === editingBranch.supervisorId)
    ? [{ id: editingBranch.supervisorId, label: editingBranch.supervisor, assignable: false }, ...supervisors]
    : supervisors;
  const formError = clientError || (saveError ? copy.formErrors[saveError] : "");
  // One supervisor per branch: a supervisor leading another branch is shown with it, and cannot be chosen.
  const takenBy = (supervisorId: string) => supervisorTakenBy(rows, supervisorId, editingBranch?.id ?? null);

  return (
    <BranchDirectoryContext.Provider value={{ rows, messages, statusPending, statusError: statusState?.error, openAddDialog, openEditDialog, openBranchPage, toggleBranchActive, removeBranch }}>
      {activeBranch ? (
        <BranchDetailWorkspace
          branch={activeBranch}
          locale={locale}
          messages={messages}
          onBack={() => window.history.pushState(null, "", "/branches")}
        />
      ) : (
        <>
          <DashboardHeader
            title={messages.navigation.adminPages.branches}
            description={messages.branchDirectory.description}
            messages={messages}
            showControls={false}
            showHeaderImage={false}
            action={<BranchAddButton />}
          />
          {children}
        </>
      )}
      <dialog
        ref={dialogRef}
        className="modal-card fleet-modal branch-create-dialog"
        aria-labelledby="branch-create-title"
        onCancel={(event) => { event.preventDefault(); closeAddDialog(); }}
        onClick={(event) => { if (event.target === event.currentTarget) closeAddDialog(); }}
      >
        <ModalHeader titleId="branch-create-title" title={editingBranch ? copy.editBranch : copy.addBranchTitle} description={copy.addBranchDescription} icon={editingBranch ? <EditIcon /> : <BranchIcon />} />
        <div className="modal-body">
        <form key={editingBranch?.id ?? "new-branch"} className="branch-create-form" action={saveAction} onSubmit={handleSubmit} aria-busy={savePending || undefined}>
          <input type="hidden" name="locale" value={locale} />
          <input type="hidden" name="id" value={editingBranch?.id ?? ""} />
          <input type="hidden" name="updatedAt" value={editingBranch?.updatedAt ?? ""} />
          <div className="branch-create-fields">
            <label className="field">
              <span className="field-label">{copy.branchName}</span>
              <input ref={nameInputRef} className="input" name="name" placeholder={copy.branchNamePlaceholder} defaultValue={editingBranch?.name ?? ""} minLength={2} maxLength={100} required />
            </label>
            <label className="field">
              <span className="field-label">{copy.regionLabel}</span>
              <select className="select" name="region" defaultValue={editingBranch?.region ?? ""} required>
                <option value="" disabled>{copy.chooseRegion}</option>
                {BRANCH_REGIONS.map((region) => <option key={region} value={region}>{copy.regions[region]}</option>)}
              </select>
            </label>
            <label className="field">
              <span className="field-label">{copy.supervisorLabel}</span>
              <select className="select" name="supervisorId" defaultValue={editingBranch?.supervisorId ?? ""}>
                <option value="">{copy.noSupervisor}</option>
                {supervisorChoices.map((option) => {
                  const other = option.id === editingBranch?.supervisorId ? null : takenBy(option.id);
                  return (
                    <option key={option.id} value={option.id} disabled={other !== null}>
                      {other ? `${option.label} — ${fill(copy.supervisorTakenOption, { branch: other.name })}` : option.label}
                    </option>
                  );
                })}
              </select>
            </label>
            <label className="field">
              <span className="field-label">{copy.workshopLabel}</span>
              <input className="input" name="workshop" list="branch-workshop-options" placeholder={copy.workshopPlaceholder} defaultValue={editingBranch?.workshop === "—" ? "" : editingBranch?.workshop ?? ""} maxLength={150} autoComplete="off" />
              <datalist id="branch-workshop-options">
                {centers.map((center) => <option key={center.id} value={center.name} />)}
              </datalist>
            </label>
            <label className="field">
              <span className="field-label">{copy.statusLabel}</span>
              <select className="select" name="status" defaultValue={editingBranch?.status ?? ""} required>
                <option value="" disabled>{copy.chooseStatus}</option>
                {BRANCH_STATUSES.map((status) => <option key={status} value={status}>{copy.states[status]}</option>)}
              </select>
            </label>
          </div>
          {formError ? <p className="notice tone-danger branch-create-error" role="alert">{formError}</p> : null}
          <ModalActions>
            <button className="btn primary" type="submit" disabled={savePending} aria-busy={savePending || undefined}>
              {editingBranch ? <SaveIcon /> : <PlusIcon />}{savePending ? copy.saving : editingBranch ? copy.updateBranch : copy.saveBranch}
            </button>
            <button className="btn secondary" type="button" onClick={closeAddDialog} disabled={savePending}><CancelIcon />{copy.cancel}</button>
          </ModalActions>
        </form>
        </div>
      </dialog>
      {confirmNode}
    </BranchDirectoryContext.Provider>
  );
}

export function BranchAddButton() {
  const context = useBranchDirectoryContext();
  return (
    <button type="button" className="btn primary" onClick={context.openAddDialog}>
      <PlusIcon />{context.messages.branchDirectory.addBranch}
    </button>
  );
}

export function useBranchDirectory() {
  const context = useBranchDirectoryContext();
  return context;
}

function useBranchDirectoryContext() {
  const context = useContext(BranchDirectoryContext);
  if (!context) throw new Error("Branch directory components must be inside BranchDirectoryWorkspace.");
  return context;
}
