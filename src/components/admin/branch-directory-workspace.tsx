"use client";

import { createContext, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { Locale } from "@/i18n/config";
import { branchDirectoryRows, type BranchDirectoryRow, type BranchRegion, type BranchStatus } from "@/data/branch-directory";
import type { Messages } from "@/i18n/types";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { BranchDetailWorkspace } from "@/components/admin/branch-detail-workspace";

type BranchDirectoryContextValue = Readonly<{
  rows: readonly BranchDirectoryRow[];
  messages: Messages;
  openAddDialog: () => void;
  openEditDialog: (branch: BranchDirectoryRow) => void;
  openBranchPage: (branch: BranchDirectoryRow) => void;
  deleteBranch: (branch: BranchDirectoryRow) => void;
}>;

const BranchDirectoryContext = createContext<BranchDirectoryContextValue | null>(null);

type ProviderProps = Readonly<{ messages: Messages; locale: Locale; children: ReactNode }>;

const regions: readonly BranchRegion[] = ["north", "riyadh", "jawf", "east", "makkah"];
const statuses: readonly BranchStatus[] = ["active", "attention"];

export function BranchDirectoryWorkspace({ messages, locale, children }: ProviderProps) {
  const [rows, setRows] = useState<readonly BranchDirectoryRow[]>(branchDirectoryRows);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingBranch, setEditingBranch] = useState<BranchDirectoryRow | null>(null);
  const [activeBranch, setActiveBranch] = useState<BranchDirectoryRow | null>(null);
  const [error, setError] = useState("");
  const dialogRef = useRef<HTMLDialogElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const copy = messages.branchDirectory;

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
    setError("");
    setDialogOpen(true);
  }

  function openEditDialog(branch: BranchDirectoryRow) {
    setEditingBranch(branch);
    setError("");
    setDialogOpen(true);
  }

  function openBranchPage(branch: BranchDirectoryRow) {
    setActiveBranch(branch);
  }

  function deleteBranch(branch: BranchDirectoryRow) {
    if (!window.confirm(`${copy.deleteConfirm}\n\n${branch.name}`)) return;
    setRows((current) => current.filter((row) => row.name !== branch.name));
  }

  function closeAddDialog() {
    setError("");
    setDialogOpen(false);
    setEditingBranch(null);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const name = String(values.get("name") ?? "").trim();
    const region = String(values.get("region") ?? "");
    const supervisor = String(values.get("supervisor") ?? "").trim();
    const workshop = String(values.get("workshop") ?? "").trim();
    const status = String(values.get("status") ?? "");

    if (!name || !regions.includes(region as BranchRegion) || !statuses.includes(status as BranchStatus)) return;
    const normalizedName = name.toLocaleLowerCase();
    if (rows.some((branch) => branch.name !== editingBranch?.name && branch.name.trim().toLocaleLowerCase() === normalizedName)) {
      setError(copy.duplicateBranch);
      return;
    }

    if (editingBranch) {
      setRows((current) => current.map((branch) => branch.name === editingBranch.name
        ? { ...branch, name, region: region as BranchRegion, supervisor: supervisor || "—", workshop: workshop || "—", status: status as BranchStatus }
        : branch));
      form.reset();
      closeAddDialog();
      return;
    }

    const newBranch: BranchDirectoryRow = {
      name,
      region: region as BranchRegion,
      supervisor: supervisor || "—",
      workers: 0,
      vehicles: 0,
      operationalVehicles: 0,
      inMaintenanceVehicles: 0,
      delayedVehicles: 0,
      openCards: 0,
      workshop: workshop || "—",
      completion: 0,
      totalCost: null,
      paid: null,
      remaining: null,
      status: status as BranchStatus,
    };

    setRows((current) => [newBranch, ...current]);
    form.reset();
    closeAddDialog();
  }

  return (
    <BranchDirectoryContext.Provider value={{ rows, messages, openAddDialog, openEditDialog, openBranchPage, deleteBranch }}>
      {activeBranch ? (
        <BranchDetailWorkspace
          branch={activeBranch}
          locale={locale}
          messages={messages}
          onBack={() => setActiveBranch(null)}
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
        className="modal-card branch-create-dialog"
        aria-labelledby="branch-create-title"
        onCancel={(event) => { event.preventDefault(); closeAddDialog(); }}
        onClick={(event) => { if (event.target === event.currentTarget) closeAddDialog(); }}
      >
        <button className="icon-btn subtle modal-close" type="button" aria-label={copy.cancel} onClick={closeAddDialog}>×</button>
        <h2 id="branch-create-title">{editingBranch ? copy.editBranch : copy.addBranchTitle}</h2>
        <p>{copy.addBranchDescription}</p>
        <form key={editingBranch?.name ?? "new-branch"} className="branch-create-form" onSubmit={handleSubmit}>
          <div className="branch-create-fields">
            <label className="field">
              <span className="field-label">{copy.branchName}</span>
              <input ref={nameInputRef} className="input" name="name" placeholder={copy.branchNamePlaceholder} defaultValue={editingBranch?.name ?? ""} required />
            </label>
            <label className="field">
              <span className="field-label">{copy.regionLabel}</span>
              <select className="select" name="region" defaultValue={editingBranch?.region ?? ""} required>
                <option value="" disabled>{copy.chooseRegion}</option>
                {regions.map((region) => <option key={region} value={region}>{copy.regions[region]}</option>)}
              </select>
            </label>
            <label className="field">
              <span className="field-label">{copy.supervisorLabel}</span>
              <input className="input" name="supervisor" placeholder={copy.supervisorPlaceholder} defaultValue={editingBranch?.supervisor === "—" ? "" : editingBranch?.supervisor ?? ""} />
            </label>
            <label className="field">
              <span className="field-label">{copy.workshopLabel}</span>
              <input className="input" name="workshop" placeholder={copy.workshopPlaceholder} defaultValue={editingBranch?.workshop === "—" ? "" : editingBranch?.workshop ?? ""} />
            </label>
            <label className="field">
              <span className="field-label">{copy.statusLabel}</span>
              <select className="select" name="status" defaultValue={editingBranch?.status ?? ""} required>
                <option value="" disabled>{copy.chooseStatus}</option>
                {statuses.map((status) => <option key={status} value={status}>{copy.states[status]}</option>)}
              </select>
            </label>
          </div>
          {error ? <p className="notice tone-danger branch-create-error" role="alert">{error}</p> : null}
          <footer className="modal-actions">
            <button className="btn secondary" type="button" onClick={closeAddDialog}>{copy.cancel}</button>
            <button className="btn primary" type="submit">{editingBranch ? copy.updateBranch : copy.saveBranch}</button>
          </footer>
        </form>
      </dialog>
    </BranchDirectoryContext.Provider>
  );
}

export function BranchAddButton() {
  const context = useBranchDirectoryContext();
  return (
    <button type="button" className="btn primary" onClick={context.openAddDialog}>
      {context.messages.branchDirectory.addBranch}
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
