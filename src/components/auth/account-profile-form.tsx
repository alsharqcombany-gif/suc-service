"use client";

import { useActionState, useState } from "react";
import { saveAccountProfile } from "@/features/auth/profile-actions";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import type { BranchOption } from "@/data/branch-directory";
import { AuthNotice } from "./auth-notice";

/** Active branches loaded on the server, or a load failure. */
export type BranchOptionsResult = Readonly<{ ok: true; options: readonly BranchOption[] } | { ok: false }>;

type Props = Readonly<{ locale: Locale; messages: Messages; initialPhone?: string | null; branchOptions: BranchOptionsResult }>;

export function AccountProfileForm({ locale, messages, initialPhone, branchOptions }: Props) {
  const copy = messages.onboarding;
  const [state, action, pending] = useActionState(saveAccountProfile, undefined);
  const [age, setAge] = useState("");
  const [phone, setPhone] = useState(initialPhone ?? "");
  const [nationality, setNationality] = useState("");
  const [address, setAddress] = useState("");
  const [city, setCity] = useState("");
  const [branch, setBranch] = useState("");
  const [shift, setShift] = useState("");
  const error = state?.error;
  const hasBranchOptions = branchOptions.ok && branchOptions.options.length > 0;
  const branchNotice = !branchOptions.ok ? copy.branchesUnavailable : branchOptions.options.length === 0 ? copy.noBranches : "";
  const parsedAge = Number(age);
  const phoneDigits = phone.replace(/\D/g, "").length;
  const validPhoneFormat = /^\+?[0-9\s().-]+$/.test(phone);
  const canContinue = Number.isSafeInteger(parsedAge) && parsedAge > 0 && validPhoneFormat && phoneDigits >= 7 && phoneDigits <= 15 &&
    Boolean(nationality.trim()) && Boolean(address.trim()) && Boolean(city.trim()) && Boolean(branch.trim()) && Boolean(shift.trim());
  const continueLabel = locale === "ar" ? "أكمل" : locale === "hi" ? "आगे बढ़ें" : locale === "ur" ? "جاری رکھیں" : "Continue";

  return (
    <form className="form-stack" action={action} aria-describedby={error ? "profile-error" : undefined}>
      {error && <AuthNotice tone="danger" id="profile-error">{copy.profileErrors[error]}</AuthNotice>}
      <input type="hidden" name="locale" value={locale} />
      <label className="field">
        <span className="field-label">{copy.age}</span>
        <input className="input" type="number" name="age" min="1" step="1" inputMode="numeric" autoComplete="off" placeholder={copy.agePlaceholder} value={age} onChange={(event) => setAge(event.currentTarget.value)} required />
      </label>
      <label className="field">
        <span className="field-label">{copy.phone}</span>
        <input className="input" type="tel" name="phone" autoComplete="tel" inputMode="tel" maxLength={24} placeholder={copy.phonePlaceholder} value={phone} onChange={(event) => setPhone(event.currentTarget.value)} required />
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
        <select className="input" name="branch" value={branch} onChange={(event) => setBranch(event.currentTarget.value)} required disabled={!hasBranchOptions} aria-describedby={branchNotice ? "profile-branch-notice" : undefined}>
          <option value="" disabled>{copy.branchPlaceholder}</option>
          {branchOptions.ok ? branchOptions.options.map((option) => <option key={option.id} value={option.id}>{option.name}</option>) : null}
        </select>
      </label>
      {branchNotice ? <AuthNotice tone="danger" id="profile-branch-notice">{branchNotice}</AuthNotice> : null}
      <label className="field">
        <span className="field-label">{copy.shift}</span>
        <select className="input" name="shift" value={shift} onChange={(event) => setShift(event.currentTarget.value)} required>
          <option value="" disabled>{copy.shiftPlaceholder}</option>
          <option value={copy.shiftOptions.morning}>{copy.shiftOptions.morning}</option>
          <option value={copy.shiftOptions.evening}>{copy.shiftOptions.evening}</option>
          <option value={copy.shiftOptions.both}>{copy.shiftOptions.both}</option>
        </select>
      </label>
      <button className="btn primary block" type="submit" disabled={pending || !canContinue} aria-busy={pending || undefined}>
        {pending ? messages.auth.pending : continueLabel}
      </button>
    </form>
  );
}
