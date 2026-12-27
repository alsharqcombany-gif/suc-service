"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useId, useMemo, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import { saveAccountProfile, saveProfileField } from "@/features/auth/profile-actions";
import { ProfileAutosave } from "@/features/auth/profile-autosave";
import { isValidIdNumber, PROFILE_FIELDS, profileFieldError, type AccountProfile, type ProfileField } from "@/features/auth/profile";
import { toWesternDigits } from "@/features/id-scan/number";
import type { ShiftOption } from "@/features/availability/model";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import type { BranchOption } from "@/data/branch-directory";
import { formatPhone, isCompleteSaudiPhone, SAUDI_DIAL_CODE } from "@/lib/phone";
import { profileBranchRule, profileRequiresIdNumber, type SystemRoleKey } from "@/lib/roles";
import type { Country } from "@/features/auth/countries";
import { useConfirm } from "@/components/fleet/confirm-dialog";
import { IconSelect, type IconSelectChoice } from "@/components/fleet/icon-select";
import { CheckIcon } from "@/components/fleet/modal-icons";
import { Card } from "@/components/layout/card";
import { CountryFlag } from "@/components/people/country-flag";
import { AuthNotice } from "./auth-notice";
import { BirthDateSelect } from "./birth-date-select";
import { IdNumberGuide, IdNumberScanner } from "./id-number-scanner";
import { ProfileCell, type ProfileCellIcon } from "./profile-cell";
import { useContentText } from "@/components/i18n/content-text";

/** Active branches loaded on the server, or a load failure. */
export type BranchOptionsResult = Readonly<{ ok: true; options: readonly BranchOption[] } | { ok: false }>;

/** The Admin's shifts (empty: none defined yet) and the one this person is on, or a load failure. */
export type ShiftOptionsResult = Readonly<{ ok: true; options: readonly ShiftOption[]; current: string | null } | { ok: false }>;

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  initialPhone?: string | null;
  /** `countryChoices` in this language. */
  countries: readonly Country[];
  branchOptions: BranchOptionsResult;
  shiftOptions: ShiftOptionsResult;
  /**
   * Edit mode (profile page): prefilled from the saved profile. Each detail is saved by itself as it changes, so there
   * is no Save button, only Done, which closes the editing (user decision 2026-12-26). The controls take the place
   * of the values in the same grid (user request 2026-12-21); `fixed` are the details that are only shown.
   * `hero`: the contents of the card above the details. It also holds Done, in the place of Edit, on every
   * screen size (user request 2026-12-26). `phoneLocked`: the account signs in with its number.
   */
  /** `lockedBranch`: the branch cannot be changed (every role except Admin); shown read-only, ignored by the server. */
  edit?: Readonly<{ profile: AccountProfile; viewHref: string; hero: ReactNode; lockedBranch?: boolean; phoneLocked?: boolean; fixed: Readonly<Record<"name" | "email" | "role", Readonly<{ label: string; value: string }>>> }>;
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

export function AccountProfileForm({ locale, messages, initialPhone, countries, branchOptions, shiftOptions, edit, role }: Props) {
  const tx = useContentText();
  const copy = messages.onboarding;
  const id = useId();
  const saved = edit?.profile;
  const [state, action, pending] = useActionState(saveAccountProfile, undefined);
  // Empty for a profile saved with an age only, until its owner chooses the date.
  const [birthDate, setBirthDate] = useState(saved?.birthDate ?? "");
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
  const countryOptions = useMemo<readonly IconSelectChoice[]>(() => {
    const options = countries.map((country) => ({ ...country, icon: <CountryFlag code={country.id} /> }));
    // A nationality typed before the list existed stays shown until a country is chosen.
    return nationality && !countries.some((country) => country.id === nationality) ? [{ id: nationality, label: nationality }, ...options] : options;
  }, [countries, nationality]);
  const error = state?.error;
  const phoneLocked = edit ? edit.phoneLocked === true : Boolean(initialPhone);

  // Edit mode only: the first-time form is saved whole, by its button.
  const router = useRouter();
  const [autosave] = useState(() => new ProfileAutosave({
    saved: { birthDate, phone, nationality, address, city, idNumber, branch, shift },
    check: (field, value) => profileFieldError(field, value, role),
    send: saveProfileField,
  }));
  const { notes, unsaved } = useSyncExternalStore(autosave.subscribe, autosave.snapshot, autosave.snapshot);
  const [leaving, setLeaving] = useState(false);
  const [confirm, confirmNode] = useConfirm();
  useEffect(() => {
    // Closing the page or switching to another app must not lose the last thing typed.
    const onHidden = () => { if (document.visibilityState === "hidden") void autosave.flush(); };
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      void autosave.flush();
    };
  }, [autosave]);

  /** `now`: a choice, complete as it is; typed values are saved after a pause or on leaving the field. */
  function changed(field: ProfileField, value: string, now = false) {
    if (!edit) return;
    autosave.change(field, value);
    if (now) void autosave.flush();
  }

  async function chooseBranch(value: string) {
    // Every role except Admin keeps the first branch it chooses, so a slip of the finger is not saved for good.
    if (edit && branchRule === "required" && value) {
      const name = branchOptions.ok ? tx(branchOptions.options.find((option) => option.id === value)?.name) : undefined;
      if (!(await confirm({ title: `${copy.branch}: ${name ?? ""}`, message: copy.profileBranchLocked, confirmLabel: messages.fleet.common.save, cancelLabel: messages.fleet.common.cancel, tone: "brand" }))) return;
    }
    setBranch(value);
    changed("branch", value, true);
  }

  async function finish() {
    if (!edit) return;
    setLeaving(true);
    if (await autosave.flush()) {
      router.push(autosave.savedAny ? `${edit.viewHref}?saved=1` : edit.viewHref, { scroll: false });
      return;
    }
    // Something was refused: its reason is under the field.
    setLeaving(false);
    const refused = autosave.snapshot().notes;
    const field = PROFILE_FIELDS.find((name) => refused[name] && refused[name] !== "saved");
    if (field) document.getElementById(`${id}-${field}`)?.focus();
  }
  const hasBranchOptions = branchOptions.ok && branchOptions.options.length > 0;
  const branchNotice = locked || branchRule === "none" ? "" : !branchOptions.ok ? copy.branchesUnavailable : branchOptions.options.length === 0 ? copy.noBranches : "";
  const phoneDigits = phone.replace(/\D/g, "").length;
  const validPhoneFormat = /^\+?[0-9\s().-]+$/.test(phone);
  const canContinue = profileFieldError("birthDate", birthDate, role) === null && validPhoneFormat && phoneDigits >= 7 && phoneDigits <= 15 && (Boolean(initialPhone) || phone === saved?.phone || isCompleteSaudiPhone(phone)) &&
    Boolean(nationality.trim()) && (branchRule !== "required" || Boolean(branch.trim())) && Boolean(shift.trim()) &&
    (!needsIdNumber || isValidIdNumber(idNumber.replace(/\s/g, "")));
  const wrongIdStart = /^[^12]/.test(idNumber);
  const optionalLabel = (label: string) => `${label} (${copy.optional})`;
  const continueLabel = copy.profileContinue;

  /** `grouped`: the control holds its own buttons, so the label names the input instead of wrapping it all. */
  const allFields: readonly ({ key: ProfileField; icon: ProfileCellIcon; label: string; control: ReactNode; grouped?: boolean } | null | undefined)[] = [
    { key: "birthDate", icon: "calendar", label: copy.birthDate, grouped: true, control: (
        <BirthDateSelect id={`${id}-birthDate`} name="birthDate" value={birthDate} locale={locale} messages={messages} onChange={(value) => { setBirthDate(value); changed("birthDate", value); }} />
    ) },
    { key: "phone", icon: "phone", label: copy.phone, control: (
        <input id={`${id}-phone`} className={phoneLocked ? "input account-profile-phone-locked" : "input"} type="tel" dir="ltr" name="phone" autoComplete={phoneLocked ? "off" : "tel"} inputMode="tel" maxLength={24} placeholder={copy.phonePlaceholder} value={phone} onChange={(event) => { setPhone(event.currentTarget.value); changed("phone", event.currentTarget.value); }} onBlur={() => { if (phoneLocked) return; const value = formatPhone(phone) || SAUDI_DIAL_CODE; setPhone(value); if (value !== phone) changed("phone", value); }} readOnly={phoneLocked} required />
    ) },
    { key: "nationality", icon: "globe", label: copy.nationality, grouped: true, control: (
        <IconSelect id={`${id}-nationality`} name="nationality" value={nationality} choices={countryOptions} placeholder={copy.nationalityPlaceholder} search={{ label: copy.nationalitySearch, noMatches: copy.nationalityNoMatches }} onChange={(value) => { setNationality(value); changed("nationality", value, true); }} required disabled={pending} />
    ) },
    needsIdNumber ? { key: "idNumber", icon: "id", label: copy.idNumberPlaceholder, grouped: true, control: (
      <>
        <IdNumberScanner messages={messages} disabled={pending} onNumber={(value) => { setIdNumber(value); changed("idNumber", value, true); }}>
          <input id={`${id}-idNumber`} className="input" type="text" name="idNumber" inputMode="numeric" autoComplete="off" dir={idNumber ? "ltr" : undefined} pattern="[12][0-9]{9}" placeholder={copy.idNumberPlaceholder} value={idNumber} onChange={(event) => { const value = toWesternDigits(event.currentTarget.value).replace(/[^0-9]/g, "").slice(0, 10); setIdNumber(value); changed("idNumber", value); }} aria-invalid={wrongIdStart || undefined} aria-describedby={idNumber ? "profile-id-number-hint" : undefined} required />
        </IdNumberScanner>
        {/* The edit form shows its own refusals under the field. */}
        <IdNumberGuide id="profile-id-number-hint" value={idNumber} error={!edit && wrongIdStart ? copy.profileErrors.invalidIdNumber : null} />
      </>
    ) } : null,
    // Optional details are not asked for at first completion; they are added later from the profile page (user request 2026-12-23).
    edit && { key: "address", icon: "pin", label: optionalLabel(copy.address), control: (
        <input id={`${id}-address`} className="input" type="text" name="address" autoComplete="street-address" maxLength={200} placeholder={copy.addressPlaceholder} value={address} onChange={(event) => { setAddress(event.currentTarget.value); changed("address", event.currentTarget.value); }} />
    ) },
    edit && { key: "city", icon: "pin", label: optionalLabel(copy.city), control: (
        <input id={`${id}-city`} className="input" type="text" name="city" autoComplete="address-level2" maxLength={120} placeholder={copy.cityPlaceholder} value={city} onChange={(event) => { setCity(event.currentTarget.value); changed("city", event.currentTarget.value); }} />
    ) },
    // Follow-up, Applications and Developer work across every branch and are never asked for one.
    branchRule === "none" ? null : { key: "branch", icon: "globe", label: branchRule === "optional" ? optionalLabel(copy.branch) : copy.branch, control: (
      <>
        {allSakakaBranches ? (
          <>
            <input id={`${id}-branch`} className="input" type="text" value={copy.allSakakaBranches} readOnly aria-describedby="profile-branch-all-sakaka" />
            <span className="hint" id="profile-branch-all-sakaka">{copy.profileBranchAllSakaka}</span>
          </>
        ) : locked && saved?.branch ? (
          <>
            <input id={`${id}-branch`} className="input" type="text" value={tx(saved.branch)} readOnly aria-describedby="profile-branch-locked" />
            <span className="hint" id="profile-branch-locked">{copy.profileBranchLocked}</span>
          </>
        ) : <select id={`${id}-branch`} className="input" name="branch" value={branch} onChange={(event) => void chooseBranch(event.currentTarget.value)} required={branchRule === "required"} disabled={!hasBranchOptions} aria-describedby={[branchNotice && "profile-branch-notice", staleBranch && !branch && "profile-branch-reselect"].filter(Boolean).join(" ") || undefined}>
          {/* Admin (`optional`): the empty choice means no branch. */}
          <option value="" disabled={branchRule === "required"}>{copy.branchPlaceholder}</option>
          {branchOptions.ok ? branchOptions.options.map((option) => <option key={option.id} value={option.id}>{tx(option.name)}</option>) : null}
        </select>}
        {staleBranch && !branch ? <span className="hint" id="profile-branch-reselect">{copy.profileBranchReselect.replace("{branch}", staleBranch)}</span> : null}
      </>
    ) },
    { key: "shift", icon: "briefcase", label: copy.shift, control: (
        <select id={`${id}-shift`} className="input" name="shift" value={shift} onChange={(event) => { setShift(event.currentTarget.value); changed("shift", event.currentTarget.value, true); }} required disabled={!shiftChoices.length && !savedShiftChoice}>
          <option value="" disabled>{copy.shiftPlaceholder}</option>
          {savedShiftChoice ? <option value={savedShiftChoice}>{tx(savedShiftChoice)}</option> : null}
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

  if (edit) {
    const { name, email, role } = edit.fixed;
    const [birthDateCell, ...otherCells] = fields.map((field) => {
      const note = notes[field.key];
      const refused = note && note !== "saving" && note !== "saved" ? note : null;
      return (
        <ProfileCell key={field.key} icon={field.icon} label={field.label} htmlFor={`${id}-${field.key}`}
          note={<span role="status">{note === "saving" ? copy.picture.saving : note === "saved" ? <><CheckIcon />{copy.profileFieldSaved}</> : null}</span>}>
          {field.control}
          {refused ? (
            <span className="hint is-refused" role="alert">
              {refused === "missingFields" ? copy.profileFieldRequired : copy.profileErrors[refused]}
              {/* The value was fine but could not be stored (no connection): there is no Save button to press again. */}
              {refused === "failed" ? <button type="button" onClick={() => void autosave.flush()}>{messages.fleet.common.retry}</button> : null}
            </span>
          ) : null}
        </ProfileCell>
      );
    });
    const done = <button className="btn primary account-profile-edit-button" type="button" onClick={() => void finish()} disabled={leaving} aria-busy={leaving || undefined}>{copy.profileDone}</button>;
    return (
      <form
        className="account-profile-form account-profile-edit-form"
        noValidate
        data-unsaved={unsaved || undefined}
        onSubmit={(event) => event.preventDefault()}
        onBlur={() => void autosave.flush()}
        onKeyDown={(event: KeyboardEvent<HTMLFormElement>) => { if (event.key === "Enter" && event.target instanceof HTMLInputElement) void autosave.flush(); }}
      >
        <Card kind="content" className="account-profile-hero" aria-label={role.value}>
          {edit.hero}
          {done}
        </Card>
        {notices}
        <div className="account-profile-grid account-profile-grid--single">
          <Card kind="content" className="account-profile-info account-profile-edit" aria-labelledby="profile-edit-title">
            <header className="panel-head">
              <span className="panel-title-group"><h2 className="panel-title" id="profile-edit-title">{copy.profileEditTitle}</h2><span className="panel-subtitle">{copy.profileEditDescription}</span></span>
            </header>
            {/* Same order as the details it replaces (`AccountProfileScreen`). */}
            <dl>
              <ProfileCell icon="person" label={name.label}>{name.value}</ProfileCell>
              {birthDateCell}
              <ProfileCell icon="mail" label={email.label}>{email.value}</ProfileCell>
              {otherCells}
              <ProfileCell icon="role" label={role.label}>{role.value}</ProfileCell>
            </dl>
          </Card>
        </div>
        {confirmNode}
      </form>
    );
  }

  return (
    <form className="form-stack account-profile-form" action={action} aria-describedby={error ? "profile-error" : undefined}>
      {error ? <AuthNotice tone="danger" id="profile-error">{copy.profileErrors[error]}</AuthNotice> : null}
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
