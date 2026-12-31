"use client";

import { useState, useTransition, type FormEvent, type ReactNode } from "react";
import { useRouter } from "@/components/offline/router";
import { fill } from "@/components/fleet/format";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { BanIcon, BranchIcon, CancelIcon, CheckIcon, EditIcon, SaveIcon, TrashIcon } from "@/components/fleet/modal-icons";
import { restoreAccount, scheduleAccountDeletion, suspendAccount, type AccountActionResult } from "@/features/accounts/actions";
import { ACCOUNT_REASON_MAX, ACCOUNT_REASON_MIN, type AccountState } from "@/features/accounts/model";
import { removePersonFromBranch, updatePersonWork, type PersonWorkResult } from "@/features/branches/person-actions";
import type { BranchVehicleChoice } from "@/features/branches/person-management";
import type { BranchOption } from "@/data/branch-directory";
import type { ShiftOption } from "@/features/availability/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { ASSIGNABLE_ROLES, isAssignableRole } from "@/features/auth/accounts";
import { profileBranchRule, type SystemRoleKey } from "@/lib/roles";
import { SAUDI_TIME_ZONE } from "@/components/fleet/format";
import { useContentText } from "@/components/i18n/content-text";

type Dialog = "edit" | "remove" | "suspend" | "delete" | "restore" | null;
type Result = PersonWorkResult | AccountActionResult;

/**
 * Admin controls on a branch team member's profile (user request 2026-12-23), at the inline end of the
 * header card: Edit (work data only: role, branch, shift, supervised vehicles), Remove from branch, Suspend /
 * Restore, Delete (scheduled 30 days ahead). Every action is authorized and checked again on the server.
 */
export function PersonManageControls({ locale, messages, branchId, userId, name, backHref, role, homeBranchId, branches, shifts, shiftId, vehicles, account, accountUnknown, protectedAccount }: Readonly<{
  locale: Locale;
  messages: Messages;
  branchId: string;
  userId: string;
  name: string;
  /** Where to go once the person is no longer on this branch's team. */
  backHref: string;
  /** null: the account has no role (nothing about its role or branch can be chosen). */
  role: SystemRoleKey | null;
  homeBranchId: string | null;
  branches: readonly BranchOption[] | null;
  shifts: readonly ShiftOption[] | null;
  shiftId: string | null;
  /** This branch's vehicles; null when not offered (not a Maintenance Supervisor) or not loaded. */
  vehicles: readonly BranchVehicleChoice[] | null;
  account: AccountState | null;
  accountUnknown: boolean;
  /** The viewer's own account or the Developer: no suspend/delete. */
  protectedAccount: boolean;
}>) {
  const tx = useContentText();
  const copy = messages.branchProfiles.person.manage;
  const router = useRouter();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const blocked = account !== null;
  /** The role picked in the form; the branch field follows it. */
  const [pickedRole, setPickedRole] = useState(role);
  const roleEditable = !protectedAccount && isAssignableRole(role);
  const branchRule = pickedRole ? profileBranchRule(pickedRole) : null;

  function open(next: Dialog) {
    setError(null);
    setPickedRole(role);
    setDialog(next);
  }

  function perform(action: () => Promise<Result>) {
    setError(null);
    startTransition(async () => {
      const result = await action().catch((): Result => ({ ok: false, error: "failed" }));
      if (!result.ok) return setError(copy.errors[result.error]);
      setDialog(null);
      // Moved off this branch: their page here no longer exists.
      if ("movedTo" in result && result.movedTo !== undefined && result.movedTo !== branchId) router.push(backHref);
      else router.refresh();
    });
  }

  function submitEdit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const nextRole = form.get("role");
    const branch = form.get("branch");
    const shift = form.get("shift");
    perform(() => updatePersonWork(branchId, userId, {
      role: typeof nextRole === "string" ? nextRole : undefined,
      branch: typeof branch === "string" ? branch : undefined,
      shift: typeof shift === "string" && shift ? shift : undefined,
      vehicles: vehicles ? form.getAll("vehicles").filter((value): value is string => typeof value === "string") : undefined,
    }));
  }

  function submitReason(event: FormEvent<HTMLFormElement>, action: (reason: string) => Promise<Result>) {
    event.preventDefault();
    const reason = new FormData(event.currentTarget).get("reason");
    perform(() => action(typeof reason === "string" ? reason : ""));
  }

  const status = account
    ? account.state === "suspended" ? copy.statusSuspended
      : account.state === "pending_deletion" && account.purgeAfter ? fill(copy.statusPending, { date: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: SAUDI_TIME_ZONE }).format(new Date(account.purgeAfter)) })
      : copy.statusDeleted
    : null;
  const branchEditable = branchRule === "required" || branchRule === "optional";
  const errorNotice = error ? <p className="notice tone-danger" role="alert">{error}</p> : null;
  const cancel = <button className="btn secondary" type="button" onClick={() => setDialog(null)} disabled={pending}><CancelIcon />{copy.cancel}</button>;

  function reasonForm(onSubmit: (event: FormEvent<HTMLFormElement>) => void, body: string, confirm: ReactNode) {
    return (
      <form onSubmit={onSubmit} aria-busy={pending || undefined}>
        <fieldset className="fleet-fieldset" disabled={pending}>
          <p className="notice tone-warning">{body}</p>
          <label className="field">
            <span className="field-label">{copy.reason} <span className="required">*</span></span>
            <textarea className="textarea" name="reason" rows={3} required minLength={ACCOUNT_REASON_MIN} maxLength={ACCOUNT_REASON_MAX} placeholder={copy.reasonPlaceholder} dir="auto" />
          </label>
          {errorNotice}
        </fieldset>
        <ModalActions>{confirm}{cancel}</ModalActions>
      </form>
    );
  }

  return (
    <div className="branch-profile-actions" role="group" aria-label={copy.actions}>
      {status ? <span className={`status sm ${account?.state === "suspended" ? "tone-warning" : "tone-danger"}`}>{status}</span> : null}
      {accountUnknown ? <span className="status sm tone-neutral">{copy.statusUnknown}</span> : null}
      {account?.state === "deleted" ? null : (
        <>
          <button className="btn sm primary" type="button" onClick={() => open("edit")} disabled={pending || blocked}><EditIcon />{copy.edit}</button>
          <span className="branch-profile-actions-divider" aria-hidden="true" />
          <button className="btn sm secondary" type="button" onClick={() => open("remove")} disabled={pending || blocked}><BranchIcon />{copy.remove}</button>
          {protectedAccount || accountUnknown ? null : blocked
            ? <button className="btn sm secondary" type="button" onClick={() => open("restore")} disabled={pending}><CheckIcon />{copy.restore}</button>
            : <button className="btn sm secondary" type="button" onClick={() => open("suspend")} disabled={pending}><BanIcon />{copy.suspend}</button>}
          {protectedAccount || accountUnknown || account?.state === "pending_deletion" ? null
            : <button className="btn sm danger" type="button" onClick={() => open("delete")} disabled={pending}><TrashIcon />{copy.delete}</button>}
        </>
      )}

      <FleetModal open={dialog === "edit"} onClose={() => setDialog(null)} titleId="person-edit-title" busy={pending} wide icon={<EditIcon />} title={copy.editTitle} description={fill(copy.editDescription, { name })}>
        <form onSubmit={submitEdit} aria-busy={pending || undefined}>
          <fieldset className="fleet-fieldset" disabled={pending}>
          <p className="notice tone-info">{copy.editNote}</p>
          {roleEditable ? (
            <label className="field">
              <span className="field-label">{copy.role}</span>
              <select className="input" name="role" value={pickedRole ?? ""} onChange={(event) => { if (isAssignableRole(event.target.value)) setPickedRole(event.target.value); }} disabled={pending}>
                {ASSIGNABLE_ROLES.map((key) => <option key={key} value={key}>{messages.navigation.roles[key]}</option>)}
              </select>
              <span className="field-hint">{copy.roleHint}</span>
            </label>
          ) : null}
          {pickedRole !== role ? <p className="notice tone-warning" role="status">{copy.roleSignOut}{branchRule === "required" ? null : ` ${copy.roleLeavesTeam}`}</p> : null}
          <label className="field">
            <span className="field-label">{copy.branch}</span>
            {!branchEditable ? <span className="field-hint">{copy.branchFixed}</span> : branches === null ? <span className="field-hint">{copy.branchUnavailable}</span> : (
              <>
                <select className="input" name="branch" defaultValue={homeBranchId ?? ""} disabled={pending}>
                  {branchRule === "optional" || homeBranchId === null ? <option value="" disabled={branchRule !== "optional"}>{copy.noBranch}</option> : null}
                  {homeBranchId && !branches.some((branch) => branch.id === homeBranchId) ? <option value={homeBranchId}>{messages.branchProfiles.person.notRecorded}</option> : null}
                  {branches.map((branch) => <option key={branch.id} value={branch.id}>{tx(branch.name)}</option>)}
                </select>
                <span className="field-hint">{copy.branchHint}</span>
              </>
            )}
          </label>
          <label className="field">
            <span className="field-label">{copy.shift}</span>
            {shifts === null ? <span className="field-hint">{messages.operations.shifts.loadError}</span> : (
              <select className="input" name="shift" defaultValue="" disabled={pending}>
                <option value="">{copy.shiftKeep}</option>
                {shifts.map((shift) => <option key={shift.id} value={shift.id}>{shift.id === shiftId ? `✓ ${shift.label}` : shift.label}</option>)}
              </select>
            )}
          </label>
          {vehicles !== null ? (
            <div className="field" role="group" aria-labelledby="person-edit-vehicles">
              <span className="field-label" id="person-edit-vehicles">{copy.vehicles}</span>
              {vehicles.length === 0 ? <span className="field-hint">{copy.vehiclesNone}</span> : vehicles.map((vehicle) => (
                <label className="check-field" key={vehicle.id}>
                  <input type="checkbox" name="vehicles" value={vehicle.id} defaultChecked={vehicle.supervisorId === userId} />
                  <span><bdi dir="auto">{vehicle.plate}</bdi>{vehicle.supervisorId && vehicle.supervisorId !== userId ? <span className="cell-muted"> · {fill(copy.vehicleWith, { name: vehicle.supervisorName ?? "—" })}</span> : null}</span>
                </label>
              ))}
              <span className="field-hint">{copy.vehiclesHint}</span>
            </div>
          ) : null}
          {errorNotice}
          </fieldset>
          <ModalActions>
            <button className="btn primary" type="submit" disabled={pending}><SaveIcon />{pending ? copy.saving : copy.save}</button>
            {cancel}
          </ModalActions>
        </form>
      </FleetModal>

      <FleetModal open={dialog === "remove"} onClose={() => setDialog(null)} titleId="person-remove-title" busy={pending} tone="danger" icon={<BranchIcon />} title={fill(copy.removeTitle, { name })}>
        <div aria-busy={pending || undefined}>
          <p className="notice tone-warning">{copy.removeBody}</p>
          {errorNotice}
          <ModalActions>
            <button className="btn danger" type="button" onClick={() => perform(() => removePersonFromBranch(branchId, userId))} disabled={pending}><BranchIcon />{pending ? copy.saving : copy.removeConfirm}</button>
            {cancel}
          </ModalActions>
        </div>
      </FleetModal>

      <FleetModal open={dialog === "suspend"} onClose={() => setDialog(null)} titleId="person-suspend-title" busy={pending} tone="danger" icon={<BanIcon />} title={fill(copy.suspendTitle, { name })}>
        {reasonForm((event) => submitReason(event, (reason) => suspendAccount(userId, reason)), copy.suspendBody,
          <button className="btn danger" type="submit" disabled={pending}><BanIcon />{pending ? copy.saving : copy.suspend}</button>)}
      </FleetModal>

      <FleetModal open={dialog === "delete"} onClose={() => setDialog(null)} titleId="person-delete-title" busy={pending} tone="danger" icon={<TrashIcon />} title={fill(copy.deleteTitle, { name })}>
        {reasonForm((event) => submitReason(event, (reason) => scheduleAccountDeletion(userId, reason)), copy.deleteBody,
          <button className="btn danger" type="submit" disabled={pending}><TrashIcon />{pending ? copy.saving : copy.delete}</button>)}
      </FleetModal>

      <FleetModal open={dialog === "restore"} onClose={() => setDialog(null)} titleId="person-restore-title" busy={pending} tone="success" icon={<CheckIcon />} title={fill(copy.restoreTitle, { name })}>
        <div aria-busy={pending || undefined}>
          <p className="notice tone-info">{copy.restoreBody}</p>
          {errorNotice}
          <ModalActions>
            <button className="btn primary" type="button" onClick={() => perform(() => restoreAccount(userId))} disabled={pending}><CheckIcon />{pending ? copy.saving : copy.restore}</button>
            {cancel}
          </ModalActions>
        </div>
      </FleetModal>
    </div>
  );
}
