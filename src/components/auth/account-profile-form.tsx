"use client";

import Link from "next/link";
import { useActionState, useId, useState, type ReactNode } from "react";
import { saveAccountProfile, updateAccountProfile } from "@/features/auth/profile-actions";
import { isAcceptedAge, isValidIdNumber, MAX_ACCOUNT_AGE, MIN_ACCOUNT_AGE, type AccountProfile } from "@/features/auth/profile";
import { toWesternDigits } from "@/features/id-scan/number";
import type { ShiftOption } from "@/features/availability/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import type { BranchOption } from "@/data/branch-directory";
import { formatPhone, isCompleteSaudiPhone, SAUDI_DIAL_CODE } from "@/lib/phone";
import { profileBranchRule, profileRequiresIdNumber, SAKAKA_ALL_BRANCHES_LABEL, type SystemRoleKey } from "@/lib/roles";
import { AuthNotice } from "./auth-notice";
import { IdNumberScanner } from "./id-number-scanner";
import { ProfileCell, type ProfileCellIcon } from "./profile-cell";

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
  /**
   * Edit mode (profile page): prefilled from the saved profile, with Save and Cancel. The controls take the place
   * of the values in the same grid (user request 2026-12-21); `fixed` are the details that are only shown.
   */
  /** `lockedBranch`: the branch cannot be changed (every role except Admin); shown read-only, ignored by the server. */
  edit?: Readonly<{ profile: AccountProfile; cancelHref: string; lockedBranch?: boolean; fixed: Readonly<Record<"name" | "email" | "role", Readonly<{ label: string; value: string }>>> }>;
  /** Decides the branch and ID-number fields (`profileBranchRule`, `profileRequiresIdNumber`, user decision 2026-12-22). */
  role: SystemRoleKey;
}>;

/** The saved branch's id: its stored id, or (older profiles) the active branch with the same name. */
function initialBranchId(profile: AccountProfile | undefined, branchOptions: BranchOptionsResult): string {
  if (!profile || !branchOptions.ok) return "";
  const byId = profile.branchId && branchOptions.options.find((option) => option.id === profile.branchId);
  if (byId) return byId.id;
  return branchOptions.options.find((option) => option.name === profile.branch)?.id ?? "";
}

export function AccountProfileForm({ locale, messages, initialPhone, branchOptions, shiftOptions, edit, role }: Props) {
  const copy = messages.onboarding;
  const id = useId();
  const saved = edit?.profile;
  const [state, action, pending] = useActionState(edit ? updateAccountProfile : saveAccountProfile, undefined);
  const [age, setAge] = useState(saved ? String(saved.age) : "");
  const [phone, setPhone] = useState(saved?.phone ?? initialPhone ?? SAUDI_DIAL_CODE);
  const [nationality, setNationality] = useState(saved?.nationality ?? "");
  const [address, setAddress] = useState(saved?.address ?? "");
  const [city, setCity] = useState(saved?.city ?? "");
  const [idNumber, setIdNumber] = useState(saved?.idNumber ?? "");
  const branchRule = profileBranchRule(role);
  const needsIdNumber = profileRequiresIdNumber(role);
  // Car Wash: belongs to every Sakaka branch, so there is no branch to choose (user decision 2026-12-19).
  const allSakakaBranches = branchRule === "allSakaka";
  const locked = branchRule !== "none" && (edit?.lockedBranch === true || allSakakaBranches);
  const [branch, setBranch] = useState(() => (locked ? "locked" : initialBranchId(saved, branchOptions)));
  const [shift, setShift] = useState((shiftOptions.ok && shiftOptions.current) || (saved?.shift ?? ""));
  // An older profile whose branch is no longer an active branch must pick its current branch again.
  const staleBranch = branchRule === "required" && !locked && saved && branchOptions.ok && !initialBranchId(saved, branchOptions) ? saved.branch : null;
  // Users choose only from the shifts the Admin defined. Keep a legacy saved label
  // available while editing an older profile until its owner selects a new shift.
  const shiftChoices: readonly ShiftOption[] = shiftOptions.ok ? shiftOptions.options : [];
  // A shift saved before that (or in another language) stays selectable so editing other fields does not lose it.
  const savedShiftChoice = saved && !(shiftOptions.ok && shiftOptions.current) && !shiftChoices.some((choice) => choice.id === saved.shift) ? saved.shift : null;
  const error = state?.error;
  const hasBranchOptions = branchOptions.ok && branchOptions.options.length > 0;
  const branchNotice = locked || branchRule === "none" ? "" : !branchOptions.ok ? copy.branchesUnavailable : branchOptions.options.length === 0 ? copy.noBranches : "";
  const parsedAge = Number(age);
  const phoneDigits = phone.replace(/\D/g, "").length;
  const validPhoneFormat = /^\+?[0-9\s().-]+$/.test(phone);
  const canContinue = /^[0-9]{1,3}$/.test(age.trim()) && isAcceptedAge(parsedAge) && validPhoneFormat && phoneDigits >= 7 && phoneDigits <= 15 && (Boolean(initialPhone) || phone === saved?.phone || isCompleteSaudiPhone(phone)) &&
    Boolean(nationality.trim()) && (branchRule !== "required" || Boolean(branch.trim())) && Boolean(shift.trim()) &&
    (!needsIdNumber || isValidIdNumber(idNumber.replace(/\s/g, "")));
  const optionalLabel = (label: string) => `${label} (${copy.optional})`;
  const continueLabel = locale === "ar" ? "أكمل" : locale === "hi" ? "आगे बढ़ें" : locale === "ur" ? "جاری رکھیں" : "Continue";

  /** `grouped`: the control holds its own buttons, so the label names the input instead of wrapping it all. */
  const allFields: readonly ({ key: string; icon: ProfileCellIcon; label: string; control: ReactNode; grouped?: boolean } | null | undefined)[] = [
    { key: "age", icon: "calendar", label: copy.age, control: (
        <input id={`${id}-age`} className="input" type="number" name="age" min={MIN_ACCOUNT_AGE} max={MAX_ACCOUNT_AGE} step="1" inputMode="numeric" autoComplete="off" placeholder={copy.agePlaceholder} value={age} onChange={(event) => setAge(event.currentTarget.value)} required />
    ) },
    { key: "phone", icon: "phone", label: copy.phone, control: (
        <input id={`${id}-phone`} className={initialPhone ? "input account-profile-phone-locked" : "input"} type="tel" dir="ltr" name="phone" autoComplete={initialPhone ? "off" : "tel"} inputMode="tel" maxLength={24} placeholder={copy.phonePlaceholder} value={phone} onChange={(event) => setPhone(event.currentTarget.value)} onBlur={() => setPhone((value) => formatPhone(value) || SAUDI_DIAL_CODE)} readOnly={Boolean(initialPhone)} required />
    ) },
    { key: "nationality", icon: "globe", label: copy.nationality, control: (
        <input id={`${id}-nationality`} className="input" type="text" name="nationality" autoComplete="country-name" maxLength={80} placeholder={copy.nationalityPlaceholder} value={nationality} onChange={(event) => setNationality(event.currentTarget.value)} required />
    ) },
    needsIdNumber ? { key: "idNumber", icon: "id", label: copy.idNumber, grouped: true, control: (
      <>
        <IdNumberScanner messages={messages} disabled={pending} onNumber={setIdNumber}>
          <input id={`${id}-idNumber`} className="input" type="text" name="idNumber" inputMode="numeric" autoComplete="off" dir="ltr" pattern="[12][0-9]{9}" placeholder={copy.idNumberPlaceholder} value={idNumber} onChange={(event) => setIdNumber(toWesternDigits(event.currentTarget.value).replace(/[^0-9]/g, "").slice(0, 10))} aria-describedby="profile-id-number-hint" required />
        </IdNumberScanner>
        <span className="hint" id="profile-id-number-hint">{copy.idNumberHint}</span>
      </>
    ) } : null,
    // Optional details are not asked for at first completion; they are added later from the profile page (user request 2026-12-23).
    edit && { key: "address", icon: "pin", label: optionalLabel(copy.address), control: (
        <input id={`${id}-address`} className="input" type="text" name="address" autoComplete="street-address" maxLength={200} placeholder={copy.addressPlaceholder} value={address} onChange={(event) => setAddress(event.currentTarget.value)} />
    ) },
    edit && { key: "city", icon: "pin", label: optionalLabel(copy.city), control: (
        <input id={`${id}-city`} className="input" type="text" name="city" autoComplete="address-level2" maxLength={120} placeholder={copy.cityPlaceholder} value={city} onChange={(event) => setCity(event.currentTarget.value)} />
    ) },
    // Follow-up, Applications and Developer work across every branch and are never asked for one.
    branchRule === "none" ? null : { key: "branch", icon: "globe", label: branchRule === "optional" ? optionalLabel(copy.branch) : copy.branch, control: (
      <>
        {allSakakaBranches ? (
          <>
            <input id={`${id}-branch`} className="input" type="text" value={SAKAKA_ALL_BRANCHES_LABEL} readOnly aria-describedby="profile-branch-all-sakaka" />
            <span className="hint" id="profile-branch-all-sakaka">{copy.profileBranchAllSakaka}</span>
          </>
        ) : locked && saved?.branch ? (
          <>
            <input id={`${id}-branch`} className="input" type="text" value={saved.branch} readOnly aria-describedby="profile-branch-locked" />
            <span className="hint" id="profile-branch-locked">{copy.profileBranchLocked}</span>
          </>
        ) : <select id={`${id}-branch`} className="input" name="branch" value={branch} onChange={(event) => setBranch(event.currentTarget.value)} required={branchRule === "required"} disabled={!hasBranchOptions} aria-describedby={[branchNotice && "profile-branch-notice", staleBranch && !branch && "profile-branch-reselect"].filter(Boolean).join(" ") || undefined}>
          {/* Admin (`optional`): the empty choice means no branch. */}
          <option value="" disabled={branchRule === "required"}>{copy.branchPlaceholder}</option>
          {branchOptions.ok ? branchOptions.options.map((option) => <option key={option.id} value={option.id}>{option.name}</option>) : null}
        </select>}
        {staleBranch && !branch ? <span className="hint" id="profile-branch-reselect">{copy.profileBranchReselect.replace("{branch}", staleBranch)}</span> : null}
      </>
    ) },
    { key: "shift", icon: "briefcase", label: copy.shift, control: (
        <select id={`${id}-shift`} className="input" name="shift" value={shift} onChange={(event) => setShift(event.currentTarget.value)} required disabled={!shiftChoices.length && !savedShiftChoice}>
          <option value="" disabled>{copy.shiftPlaceholder}</option>
          {savedShiftChoice ? <option value={savedShiftChoice}>{savedShiftChoice}</option> : null}
          {shiftChoices.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}
        </select>
    ) },
  ];
  const fields = allFields.filter((field) => field != null);
  const notices = (
    <>
      {branchNotice ? <AuthNotice tone="danger" id="profile-branch-notice">{branchNotice}</AuthNotice> : null}
      {shiftOptions.ok ? null : <AuthNotice tone="danger">{copy.shiftsUnavailable}</AuthNotice>}
      {shiftOptions.ok && !shiftChoices.length && !savedShiftChoice ? <AuthNotice tone="warning">{copy.noShifts}</AuthNotice> : null}
    </>
  );
  const errorNotice = error ? <AuthNotice tone="danger" id="profile-error">{copy.profileErrors[error]}</AuthNotice> : null;

  if (edit) {
    const { name, email, role } = edit.fixed;
    const [ageCell, ...otherCells] = fields.map((field) => <ProfileCell key={field.key} icon={field.icon} label={field.label} htmlFor={`${id}-${field.key}`}>{field.control}</ProfileCell>);
    return (
      <form className="account-profile-form account-profile-edit-form" action={action} aria-describedby={error ? "profile-error" : undefined}>
        <input type="hidden" name="locale" value={locale} />
        {/* Same order as the details it replaces (`AccountProfileScreen`). */}
        <dl>
          <ProfileCell icon="person" label={name.label}>{name.value}</ProfileCell>
          {ageCell}
          <ProfileCell icon="mail" label={email.label}>{email.value}</ProfileCell>
          {otherCells}
          <ProfileCell icon="role" label={role.label}>{role.value}</ProfileCell>
        </dl>
        <div className="account-profile-edit-foot">
          {errorNotice}
          {notices}
          <div className="account-profile-edit-actions">
            <button className="btn primary" type="submit" disabled={pending || !canContinue} aria-busy={pending || undefined}>
              {pending ? messages.auth.pending : copy.profileSave}
            </button>
            <Link className="btn secondary" href={edit.cancelHref} scroll={false} aria-disabled={pending || undefined}>{copy.profileCancel}</Link>
          </div>
        </div>
      </form>
    );
  }

  return (
    <form className="form-stack account-profile-form" action={action} aria-describedby={error ? "profile-error" : undefined}>
      {errorNotice}
      <input type="hidden" name="locale" value={locale} />
      {fields.map((field) => field.grouped ? (
        <div className="field" key={field.key}>
          <label className="field-label" htmlFor={`${id}-${field.key}`}>{field.label}</label>
          {field.control}
        </div>
      ) : (
        <label className="field" key={field.key}>
          <span className="field-label">{field.label}</span>
          {field.control}
        </label>
      ))}
      {notices}
      <button className="btn primary block" type="submit" disabled={pending || !canContinue} aria-busy={pending || undefined}>
        {pending ? messages.auth.pending : continueLabel}
      </button>
    </form>
  );
}
