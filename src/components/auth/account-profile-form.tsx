"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { saveAccountProfile, updateAccountProfile } from "@/features/auth/profile-actions";
import { isAcceptedAge, MAX_ACCOUNT_AGE, MIN_ACCOUNT_AGE, type AccountProfile } from "@/features/auth/profile";
import type { ShiftOption } from "@/features/availability/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import type { BranchOption } from "@/data/branch-directory";
import { SAKAKA_ALL_BRANCHES_LABEL } from "@/lib/roles";
import { AuthNotice } from "./auth-notice";

/** Active branches loaded on the server, or a load failure. */
export type BranchOptionsResult = Readonly<{ ok: true; options: readonly BranchOption[] } | { ok: false }>;

/** The Admin's shifts (empty: none defined yet) and the one this person is on, or a load failure. */
export type ShiftOptionsResult = Readonly<{ ok: true; options: readonly ShiftOption[]; current: string | null } | { ok: false }>;

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  initialPhone?: string | null;
  branchOptions: BranchOptionsResult;
  shiftOptions: ShiftOptionsResult;
  /** Edit mode (profile page): prefilled from the saved profile, with Save and Cancel. */
  /** `lockedBranch`: the branch cannot be changed (every role except Admin); shown read-only, ignored by the server. */
  edit?: Readonly<{ profile: AccountProfile; cancelHref: string; lockedBranch?: boolean }>;
  /** Car Wash: belongs to every Sakaka branch, so there is no branch to choose (user decision 2026-12-19). */
  allSakakaBranches?: boolean;
}>;

/** The saved branch's id: its stored id, or (older profiles) the active branch with the same name. */
function initialBranchId(profile: AccountProfile | undefined, branchOptions: BranchOptionsResult): string {
  if (!profile || !branchOptions.ok) return "";
  const byId = profile.branchId && branchOptions.options.find((option) => option.id === profile.branchId);
  if (byId) return byId.id;
  return branchOptions.options.find((option) => option.name === profile.branch)?.id ?? "";
}

export function AccountProfileForm({ locale, messages, initialPhone, branchOptions, shiftOptions, edit, allSakakaBranches = false }: Props) {
  const copy = messages.onboarding;
  const saved = edit?.profile;
  const [state, action, pending] = useActionState(edit ? updateAccountProfile : saveAccountProfile, undefined);
  const [age, setAge] = useState(saved ? String(saved.age) : "");
  const [phone, setPhone] = useState(saved?.phone ?? initialPhone ?? "");
  const [nationality, setNationality] = useState(saved?.nationality ?? "");
  const [address, setAddress] = useState(saved?.address ?? "");
  const [city, setCity] = useState(saved?.city ?? "");
  const locked = edit?.lockedBranch === true || allSakakaBranches;
  const [branch, setBranch] = useState(() => (locked ? "locked" : initialBranchId(saved, branchOptions)));
  const [shift, setShift] = useState((shiftOptions.ok && shiftOptions.current) || (saved?.shift ?? ""));
  // An older profile whose branch is no longer an active branch must pick its current branch again.
  const staleBranch = !locked && saved && branchOptions.ok && !initialBranchId(saved, branchOptions) ? saved.branch : null;
  // Users choose only from the shifts the Admin defined. Keep a legacy saved label
  // available while editing an older profile until its owner selects a new shift.
  const shiftChoices: readonly ShiftOption[] = shiftOptions.ok ? shiftOptions.options : [];
  // A shift saved before that (or in another language) stays selectable so editing other fields does not lose it.
  const savedShiftChoice = saved && !(shiftOptions.ok && shiftOptions.current) && !shiftChoices.some((choice) => choice.id === saved.shift) ? saved.shift : null;
  const error = state?.error;
  const hasBranchOptions = branchOptions.ok && branchOptions.options.length > 0;
  const branchNotice = locked ? "" : !branchOptions.ok ? copy.branchesUnavailable : branchOptions.options.length === 0 ? copy.noBranches : "";
  const parsedAge = Number(age);
  const phoneDigits = phone.replace(/\D/g, "").length;
  const validPhoneFormat = /^\+?[0-9\s().-]+$/.test(phone);
  const canContinue = /^[0-9]{1,3}$/.test(age.trim()) && isAcceptedAge(parsedAge) && validPhoneFormat && phoneDigits >= 7 && phoneDigits <= 15 &&
    Boolean(nationality.trim()) && Boolean(address.trim()) && Boolean(city.trim()) && Boolean(branch.trim()) && Boolean(shift.trim());
  const continueLabel = locale === "ar" ? "أكمل" : locale === "hi" ? "आगे बढ़ें" : locale === "ur" ? "جاری رکھیں" : "Continue";

  return (
    <form className={edit ? "form-stack account-profile-edit-form account-profile-form" : "form-stack account-profile-form"} action={action} aria-describedby={error ? "profile-error" : undefined}>
      {error && <AuthNotice tone="danger" id="profile-error">{copy.profileErrors[error]}</AuthNotice>}
      <input type="hidden" name="locale" value={locale} />
      <label className="field">
        <span className="field-label">{copy.age}</span>
        <input className="input" type="number" name="age" min={MIN_ACCOUNT_AGE} max={MAX_ACCOUNT_AGE} step="1" inputMode="numeric" autoComplete="off" placeholder={copy.agePlaceholder} value={age} onChange={(event) => setAge(event.currentTarget.value)} required />
      </label>
      <label className="field">
        <span className="field-label">{copy.phone}</span>
        <input className={initialPhone ? "input account-profile-phone-locked" : "input"} type="tel" name="phone" autoComplete={initialPhone ? "off" : "tel"} inputMode="tel" maxLength={24} placeholder={copy.phonePlaceholder} value={phone} onChange={(event) => setPhone(event.currentTarget.value)} readOnly={Boolean(initialPhone)} required />
      </label>
      <label className="field">
        <span className="field-label">{copy.nationality}</span>
        <input className="input" type="text" name="nationality" autoComplete="country-name" maxLength={80} placeholder={copy.nationalityPlaceholder} value={nationality} onChange={(event) => setNationality(event.currentTarget.value)} required />
      </label>
      <label className="field">
        <span className="field-label">{copy.address}</span>
        <input className="input" type="text" name="address" autoComplete="street-address" maxLength={200} placeholder={copy.addressPlaceholder} value={address} onChange={(event) => setAddress(event.currentTarget.value)} required />
      </label>
      <label className="field">
        <span className="field-label">{copy.city}</span>
        <input className="input" type="text" name="city" autoComplete="address-level2" maxLength={120} placeholder={copy.cityPlaceholder} value={city} onChange={(event) => setCity(event.currentTarget.value)} required />
      </label>
      <label className="field">
        <span className="field-label">{copy.branch}</span>
        {allSakakaBranches ? (
          <>
            <input className="input" type="text" value={SAKAKA_ALL_BRANCHES_LABEL} readOnly aria-describedby="profile-branch-all-sakaka" />
            <span className="hint" id="profile-branch-all-sakaka">{copy.profileBranchAllSakaka}</span>
          </>
        ) : locked && saved ? (
          <>
            <input className="input" type="text" value={saved.branch} readOnly aria-describedby="profile-branch-locked" />
            <span className="hint" id="profile-branch-locked">{copy.profileBranchLocked}</span>
          </>
        ) : <select className="input" name="branch" value={branch} onChange={(event) => setBranch(event.currentTarget.value)} required disabled={!hasBranchOptions} aria-describedby={[branchNotice && "profile-branch-notice", staleBranch && !branch && "profile-branch-reselect"].filter(Boolean).join(" ") || undefined}>
          <option value="" disabled>{copy.branchPlaceholder}</option>
          {branchOptions.ok ? branchOptions.options.map((option) => <option key={option.id} value={option.id}>{option.name}</option>) : null}
        </select>}
        {staleBranch && !branch ? <span className="hint" id="profile-branch-reselect">{copy.profileBranchReselect.replace("{branch}", staleBranch)}</span> : null}
      </label>
      {branchNotice ? <AuthNotice tone="danger" id="profile-branch-notice">{branchNotice}</AuthNotice> : null}
      <label className="field">
        <span className="field-label">{copy.shift}</span>
        <select className="input" name="shift" value={shift} onChange={(event) => setShift(event.currentTarget.value)} required disabled={!shiftChoices.length && !savedShiftChoice}>
          <option value="" disabled>{copy.shiftPlaceholder}</option>
          {savedShiftChoice ? <option value={savedShiftChoice}>{savedShiftChoice}</option> : null}
          {shiftChoices.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
        </select>
      </label>
      {shiftOptions.ok ? null : <AuthNotice tone="danger">{copy.shiftsUnavailable}</AuthNotice>}
      {shiftOptions.ok && !shiftChoices.length && !savedShiftChoice ? <AuthNotice tone="warning">{copy.noShifts}</AuthNotice> : null}
      {edit ? (
        <div className="account-profile-edit-actions">
          <button className="btn primary" type="submit" disabled={pending || !canContinue} aria-busy={pending || undefined}>
            {pending ? messages.auth.pending : copy.profileSave}
          </button>
          <Link className="btn secondary" href={edit.cancelHref} aria-disabled={pending || undefined}>{copy.profileCancel}</Link>
        </div>
      ) : (
        <button className="btn primary block" type="submit" disabled={pending || !canContinue} aria-busy={pending || undefined}>
          {pending ? messages.auth.pending : continueLabel}
        </button>
      )}
    </form>
  );
}
