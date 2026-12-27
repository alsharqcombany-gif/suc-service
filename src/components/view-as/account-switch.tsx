"use client";

import { useMemo, useState, useTransition, type KeyboardEvent, type ReactNode } from "react";
import { FleetModal, ModalActions } from "@/components/fleet/modal";
import { CancelIcon, CheckIcon, UserSwitchIcon } from "@/components/fleet/modal-icons";
import { fill } from "@/components/fleet/format";
import { startViewAs } from "@/features/view-as/actions";
import type { ViewAsCandidate, ViewAsRole } from "@/features/view-as/model";
import type { Messages } from "@/i18n/types";
import { useContentText } from "@/components/i18n/content-text";

type Branch = Readonly<{ id: string; name: string }>;

type Props = Readonly<{
  messages: Messages;
  /** Accounts and branches to choose from; null when they could not be loaded. */
  options: Readonly<{ branches: readonly Branch[]; people: readonly ViewAsCandidate[] }> | null;
}>;

/** Card order of the reference dialog. */
const ORDER: readonly ViewAsRole[] = ["worker", "supervisor", "followup", "driver", "carwash", "applications"];
/** Follow-up accounts are chosen directly (no branch step), as in the reference. */
const BRANCHLESS: readonly ViewAsRole[] = ["followup", "applications"];
/** Branch option for accounts without a (known, active) branch. */
const NO_BRANCH = "none";

const ICONS: Readonly<Record<ViewAsRole, ReactNode>> = {
  worker: <><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0M19 8h3M20.5 6.5v3" /></>,
  supervisor: <path d="M14.7 6.3a5 5 0 0 0-6.4 6.4L3 18l3 3 5.3-5.3a5 5 0 0 0 6.4-6.4l-3 3-3-3 3-3Z" />,
  followup: <><path d="M4 4h16v16H4zM8 8h8M8 12h8M8 16h5" /><path d="m16 16 2 2 4-4" /></>,
  driver: <><path d="M3 7h12l3 5h3v6h-2M5 18H3V7m5 11h7" /><circle cx="6" cy="18" r="2" /><circle cx="18" cy="18" r="2" /></>,
  applications: <><rect x="6" y="2" width="12" height="20" rx="2.5" /><path d="M10 18h4M9 7h6M9 11h4" /></>,
  carwash: <><path d="M4 16h16l-1.6-5H5.6L4 16Z" /><path d="M5 16v3h2v-1.5h10V19h2v-3" /><path d="M8 7c0-1.2 1-2 1-3M12 7c0-1.2 1-2 1-3M16 7c0-1.2 1-2 1-3" /></>,
};

const SwitchIcon = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M16 3l4 4-4 4M20 7H9a5 5 0 0 0-5 5M8 21l-4-4 4-4M4 17h11a5 5 0 0 0 5-5" /></svg>;

/**
 * "تبديل الحساب" (design: prime-branch-design/admin, #account-switch-dialog):
 * choose a role, its branch and person, confirm, and open that account view
 * only. The server re-checks the permission and the account (`startViewAs`).
 */
export function AccountSwitch({ messages, options }: Props) {
  const tx = useContentText();
  const copy = messages.viewAs;
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [role, setRole] = useState<ViewAsRole>(ORDER[0]);
  const [branchByRole, setBranchByRole] = useState<Partial<Record<ViewAsRole, string>>>({});
  const [personByRole, setPersonByRole] = useState<Partial<Record<ViewAsRole, string>>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const branchIds = useMemo(() => new Set(options?.branches.map((branch) => branch.id) ?? []), [options]);
  const branchKey = (person: ViewAsCandidate) => (person.branchId && branchIds.has(person.branchId) ? person.branchId : NO_BRANCH);

  const person = options?.people.find((candidate) => candidate.id === personByRole[role]) ?? null;

  function select(next: ViewAsRole) {
    setRole(next);
    setError(null);
  }

  /** Radio-group keys: Enter/Space select; arrows move (and select) like native radios. */
  function onCardKey(event: KeyboardEvent<HTMLDivElement>, current: ViewAsRole) {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") { event.preventDefault(); select(current); return; }
    const step = { ArrowDown: 1, ArrowUp: -1, ArrowLeft: 1, ArrowRight: -1 }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    // RTL: the next card is to the left.
    const forward = document.dir === "ltr" && (event.key === "ArrowLeft" || event.key === "ArrowRight") ? -step : step;
    const next = ORDER[(ORDER.indexOf(current) + forward + ORDER.length) % ORDER.length];
    select(next);
    event.currentTarget.parentElement?.querySelector<HTMLElement>(`[data-role="${next}"]`)?.focus();
  }

  function close() {
    if (pending) return;
    setOpen(false);
    setConfirming(false);
    setError(null);
  }

  /**
   * Opens the account in a new tab and keeps this one as the viewer's own
   * (user request 2026-12-12). The tab is opened within the click so popup
   * blockers allow it, then pointed at the view once the server agreed.
   */
  function confirm() {
    if (!person) return;
    const tab = window.open("", "_blank");
    startTransition(async () => {
      const result = await startViewAs(person.id).catch(() => ({ ok: false as const, error: "failed" as const }));
      if (!result.ok) {
        tab?.close();
        setConfirming(false);
        setError(copy.errors[result.error]);
        return;
      }
      if (tab) {
        tab.opener = null;
        tab.location.href = result.url;
      } else {
        // Popups blocked: open the view here instead (the banner leads back).
        window.location.assign(result.url);
      }
      setConfirming(false);
      setOpen(false);
    });
  }

  return (
    <>
      <button type="button" className="intro-account-switch" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        <SwitchIcon />{copy.open}
      </button>

      <FleetModal open={open} onClose={close} titleId="account-switch-title" title={copy.title} description={copy.description} busy={pending} icon={<UserSwitchIcon />} className="account-switch-modal">
        {options === null ? (
          <p className="account-switch-error account-switch-load-error" role="alert">{copy.loadError}</p>
        ) : (
          <>
            <div className="account-switch-options" role="radiogroup" aria-labelledby="account-switch-title">
              {ORDER.map((option) => {
                const people = options.people.filter((candidate) => candidate.role === option);
                const branchless = BRANCHLESS.includes(option);
                const branch = branchByRole[option] ?? "";
                const branches = [
                  ...options.branches.filter((item) => people.some((candidate) => branchKey(candidate) === item.id)),
                  ...(people.some((candidate) => branchKey(candidate) === NO_BRANCH) ? [{ id: NO_BRANCH, name: copy.noBranch }] : []),
                ];
                const shown = branchless ? people : people.filter((candidate) => branch && branchKey(candidate) === branch);
                const roleCopy = copy.roles[option];
                const personSelect = (
                  <select
                    className="account-option-person-select"
                    aria-label={fill(copy.personLabel, { role: roleCopy.person })}
                    value={personByRole[option] ?? ""}
                    disabled={pending || (!branchless && !branch) || people.length === 0}
                    onChange={(event) => { const value = event.currentTarget.value; setPersonByRole((current) => ({ ...current, [option]: value })); select(option); }}
                  >
                    <option value="">{people.length === 0 ? copy.noPeople : branchless ? copy.chooseAccount : copy.choosePerson}</option>
                    {shown.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}</option>)}
                  </select>
                );
                return (
                  <div
                    key={option}
                    className={`account-switch-option${role === option ? " selected" : ""}`}
                    data-role={option}
                    role="radio"
                    aria-checked={role === option}
                    aria-labelledby={`account-switch-${option}`}
                    tabIndex={role === option ? 0 : -1}
                    onClick={(event) => { if (!(event.target as HTMLElement).closest("select")) select(option); }}
                    onKeyDown={(event) => onCardKey(event, option)}
                  >
                    <span className="account-switch-icon" aria-hidden="true"><svg viewBox="0 0 24 24">{ICONS[option]}</svg></span>
                    <strong id={`account-switch-${option}`}>{roleCopy.title}</strong>
                    <small>{roleCopy.description}</small>
                    {branchless ? personSelect : (
                      <div className="account-option-selectors">
                        <select
                          className="account-option-person-select"
                          aria-label={fill(copy.branchLabel, { role: roleCopy.person })}
                          value={branch}
                          disabled={pending || people.length === 0}
                          onChange={(event) => {
                            const value = event.currentTarget.value;
                            setBranchByRole((current) => ({ ...current, [option]: value }));
                            setPersonByRole((current) => ({ ...current, [option]: "" }));
                            select(option);
                          }}
                        >
                          <option value="">{copy.chooseBranch}</option>
                          {branches.map((item) => <option key={item.id} value={item.id}>{tx(item.name)}</option>)}
                        </select>
                        {personSelect}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {error ? <p className="account-switch-error" role="alert">{error}</p> : null}
          </>
        )}
        <ModalActions>
          {options !== null ? (
            <button type="button" className="btn primary account-switch-submit" disabled={!person || pending} onClick={() => setConfirming(true)}>
              <UserSwitchIcon />{person ? fill(copy.submit, { name: person.name }) : copy.open}
            </button>
          ) : null}
          <button type="button" className="btn secondary account-switch-cancel" onClick={close} disabled={pending}><CancelIcon />{copy.cancel}</button>
        </ModalActions>
      </FleetModal>

      <FleetModal
        open={confirming}
        onClose={() => { if (!pending) setConfirming(false); }}
        titleId="account-confirm-title"
        title={copy.confirmTitle}
        description={person ? fill(copy.confirmMessage, { name: person.name, role: copy.roles[person.role].person }) : undefined}
        busy={pending}
        icon={<UserSwitchIcon />}
        className="confirm account-confirm-modal"
      >
        <ModalActions>
          <button type="button" className="btn primary" onClick={confirm} disabled={pending} aria-busy={pending}><CheckIcon />{copy.confirmYes}</button>
          <button type="button" className="btn secondary" onClick={() => setConfirming(false)} disabled={pending}><CancelIcon />{copy.confirmNo}</button>
        </ModalActions>
      </FleetModal>
    </>
  );
}
