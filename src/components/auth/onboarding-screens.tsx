import Link from "next/link";
import type { ReactNode } from "react";
import { AuthScreen } from "@/components/auth/auth-screen";
import type { AccountProfile } from "@/features/auth/profile";
import { loginPath } from "@/features/auth/routes";
import { getLocalizedPath, type Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import type { SystemRoleKey } from "@/lib/roles";
import { AccountProfileForm, type BranchOptionsResult, type ShiftOptionsResult } from "./account-profile-form";
import { AuthNotice } from "./auth-notice";
import { RegistrationDeviceWatcher } from "./registration-device-watcher";
import { dismissRegistrationNotice } from "@/features/registration/device-actions";
import type { DeviceRegistrationStatus } from "@/features/registration/device";
import { Card } from "@/components/layout/card";

type OnboardingScreenProps = Readonly<{ locale: Locale; messages: Messages }>;

/**
 * The pending registration page. `status` is read on the server from this
 * browser's device cookie: null when the browser has none (the generic page).
 */
export function RegistrationPendingScreen({ locale, messages, status }: OnboardingScreenProps & Readonly<{ status: DeviceRegistrationStatus | null }>) {
  const copy = messages.onboarding;
  const auth = messages.auth;

  if (status === "rejected") {
    return (
      <AuthScreen locale={locale} messages={messages} title={copy.pendingRejectedTitle} description={copy.pendingRejectedDescription} cardClassName="registration-pending-card">
        <form className="form-actions registration-pending-actions" action={dismissRegistrationNotice}>
          <input type="hidden" name="locale" value={locale} />
          <button className="btn primary" type="submit">{copy.pendingContinueToLogin}</button>
        </form>
      </AuthScreen>
    );
  }

  if (status !== null) {
    // Pending, approved (signing in), or unknown (the watcher clears it and reloads).
    return (
      <AuthScreen
        locale={locale}
        messages={messages}
        title={status === "approved" ? copy.pendingApprovedTitle : copy.pendingTitle}
        description={status === "approved" ? copy.pendingSigningIn : copy.pendingDescription}
        cardClassName="registration-pending-card"
      >
        <RegistrationDeviceWatcher initialStatus={status} messages={messages} loginHref={loginPath(locale)} />
      </AuthScreen>
    );
  }

  return (
    <AuthScreen locale={locale} messages={messages} title={copy.pendingTitle} description={copy.pendingDescription} cardClassName="registration-pending-card">
      <p className="notice tone-info registration-pending-note" role="note">{auth.registration.note}</p>
    </AuthScreen>
  );
}

type AccountProfileScreenProps = OnboardingScreenProps & Readonly<{
  role: SystemRoleKey;
  profile: AccountProfile | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  branchOptions?: BranchOptionsResult;
  shiftOptions?: ShiftOptionsResult;
  /** Completed profile: the name of the shift the person picked, in this language. */
  shiftName?: string | null;
  /** Completed profile: show the edit form instead of the details. */
  editing?: boolean;
  /** Completed profile: confirm a successful save. */
  saved?: boolean;
  /** Completed profile: the branch can no longer be changed (every role except Admin). */
  branchLocked?: boolean;
  /** Admin: the "Performance evaluations" section (evaluation cards), rendered by the page. */
  evaluations?: ReactNode;
  /** Admin: shift setup stays available while completing a first profile. */
  shiftManagement?: ReactNode;
}>;

export function AccountProfileScreen({ locale, messages, role, profile, name, email, phone, branchOptions, shiftOptions, shiftName, editing = false, saved = false, branchLocked = false, evaluations, shiftManagement }: AccountProfileScreenProps) {
  const copy = messages.onboarding;
  if (!profile) {
    return (
      <AuthScreen locale={locale} messages={messages} title={copy.profileTitle} description={copy.profileDescription} cardClassName="account-profile-completion-card" afterCard={shiftManagement}>
        <AccountProfileForm locale={locale} messages={messages} initialPhone={phone} branchOptions={branchOptions ?? { ok: false }} shiftOptions={shiftOptions ?? { ok: false }} allSakakaBranches={role === "carwash"} />
      </AuthScreen>
    );
  }
  const profilePath = getLocalizedPath(locale, "account-profile");
  const placeholder = locale === "ar" ? "غير مضاف" : locale === "hi" ? "जोड़ा नहीं गया" : locale === "ur" ? "شامل نہیں" : "Not added";
  const fields = [
    { label: locale === "ar" ? "الاسم" : "Name", value: name ?? placeholder, icon: "person" },
    { label: copy.age, value: profile ? String(profile.age) : placeholder, icon: "calendar" },
    { label: locale === "ar" ? "البريد الإلكتروني" : "Email", value: email ?? placeholder, icon: "mail" },
    { label: copy.phone, value: profile.phone, icon: "phone" },
    { label: copy.nationality, value: profile.nationality, icon: "globe" },
    { label: copy.address, value: profile.address, icon: "pin" },
    { label: copy.city, value: profile.city, icon: "pin" },
    { label: copy.branch, value: profile?.branch ?? placeholder, icon: "globe" },
    { label: copy.shift, value: shiftName ?? profile?.shift ?? placeholder, icon: "briefcase" },
  ];

  return (
    <section className="account-profile-page">
      <header className="account-profile-heading">
        <div><h1>{copy.profileViewTitle}</h1><p>{copy.profileViewDescription}</p></div>
      </header>
      <Card kind="content" className="account-profile-hero" aria-label={messages.navigation.roles[role]}>
        <div className="account-profile-avatar" aria-hidden="true">{(messages.navigation.roles[role] ?? "?").slice(0, 2)}</div>
        <div className="account-profile-identity">
          <h2>{name ?? email ?? messages.navigation.roles[role]}</h2>
          <p>{messages.navigation.roles[role]}</p>
          <span className="status tone-brand">{messages.navigation.roles[role]}</span>
        </div>
        {editing ? null : <Link className="btn secondary account-profile-edit-button" href={`${profilePath}?edit=1`}>{copy.profileEdit}</Link>}
      </Card>
      {saved && !editing ? <AuthNotice tone="success">{copy.profileSaved}</AuthNotice> : null}
      <div className="account-profile-grid account-profile-grid--single">
        {editing ? (
          <Card kind="content" className="account-profile-info account-profile-edit" aria-labelledby="profile-edit-title"><header className="panel-head">
              <span className="panel-title-group"><h2 className="panel-title" id="profile-edit-title">{copy.profileEditTitle}</h2><span className="panel-subtitle">{copy.profileEditDescription}</span></span>
            </header><AccountProfileForm locale={locale} messages={messages} branchOptions={branchOptions ?? { ok: false }} shiftOptions={shiftOptions ?? { ok: false }} edit={{ profile, cancelHref: profilePath, lockedBranch: branchLocked }} allSakakaBranches={role === "carwash"} /></Card>
        ) : (
        <details className="panel account-profile-info" open>
          <summary className="panel-head"><span><span className="panel-title">{copy.personalInformation}</span><span className="panel-subtitle">{copy.profileViewDescription}</span></span><span className="account-profile-disclosure" aria-hidden="true">⌄</span></summary>
          <dl>{fields.map((field) => <div key={field.label}><span className="account-profile-icon" aria-hidden="true">{field.icon === "mail" ? "✉" : field.icon === "phone" ? "⌕" : field.icon === "calendar" ? "▦" : field.icon === "pin" ? "⌖" : field.icon === "globe" ? "◎" : "▣"}</span><dt>{field.label}</dt><dd>{field.value}</dd></div>)}<div><span className="account-profile-icon" aria-hidden="true">▤</span><dt>{locale === "ar" ? "الدور الوظيفي" : "Role"}</dt><dd>{messages.navigation.roles[role]}</dd></div></dl>
        </details>
        )}
      </div>
      {evaluations}
    </section>
  );
}
