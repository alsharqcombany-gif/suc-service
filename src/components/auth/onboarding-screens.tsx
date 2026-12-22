import { Avatar } from "@/components/people/avatar";
import { PresenceAvatar, PresenceLine } from "@/components/availability/presence";
import type { Availability } from "@/features/availability/model";
import { ProfilePictureField } from "@/components/people/profile-picture-field";
import Link from "next/link";
import type { ReactNode } from "react";
import { AuthScreen } from "@/components/auth/auth-screen";
import type { AccountProfile } from "@/features/auth/profile";
import { loginPath } from "@/features/auth/routes";
import { getLocalizedPath, type Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { profileBranchRule, profileRequiresIdNumber, type SystemRoleKey } from "@/lib/roles";
import { AccountProfileForm, type BranchOptionsResult, type ShiftOptionsResult } from "./account-profile-form";
import { AuthNotice } from "./auth-notice";
import { ProfileCell, type ProfileCellIcon } from "./profile-cell";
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
  /** Address of the person's picture; null = none. */
  avatarUrl?: string | null;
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
  /** Worker and Driver: their live status, shown as a dot on the picture; null/omitted: none shown. */
  presence?: Availability | null;
}>;

export function AccountProfileScreen({ locale, messages, role, profile, name, email, phone, avatarUrl = null, branchOptions, shiftOptions, shiftName, editing = false, saved = false, branchLocked = false, evaluations, shiftManagement, presence = null }: AccountProfileScreenProps) {
  const copy = messages.onboarding;
  if (!profile) {
    return (
      <AuthScreen locale={locale} messages={messages} title={copy.profileTitle} description={copy.profileDescription} cardClassName="account-profile-completion-card" afterCard={shiftManagement}>
        <AccountProfileForm locale={locale} messages={messages} initialPhone={phone} branchOptions={branchOptions ?? { ok: false }} shiftOptions={shiftOptions ?? { ok: false }} role={role} />
      </AuthScreen>
    );
  }
  const profilePath = getLocalizedPath(locale, "account-profile");
  const placeholder = locale === "ar" ? "غير مضاف" : locale === "hi" ? "जोड़ा नहीं गया" : locale === "ur" ? "شامل نہیں" : "Not added";
  const fixed = {
    name: { label: locale === "ar" ? "الاسم" : "Name", value: name ?? placeholder },
    email: { label: locale === "ar" ? "البريد الإلكتروني" : "Email", value: email ?? placeholder },
    role: { label: locale === "ar" ? "الدور الوظيفي" : "Role", value: messages.navigation.roles[role] },
  };
  // Branch and ID number only for the roles asked for them (user decision 2026-12-22); empty optional details show "Not added".
  const fields: readonly ({ label: string; value: string; icon: ProfileCellIcon } | null)[] = [
    { ...fixed.name, icon: "person" },
    { label: copy.age, value: String(profile.age), icon: "calendar" },
    { ...fixed.email, icon: "mail" },
    { label: copy.phone, value: profile.phone, icon: "phone" },
    profileRequiresIdNumber(role) ? { label: copy.idNumber, value: profile.idNumber ?? placeholder, icon: "id" } : null,
    { label: copy.nationality, value: profile.nationality, icon: "globe" },
    { label: copy.address, value: profile.address ?? placeholder, icon: "pin" },
    { label: copy.city, value: profile.city ?? placeholder, icon: "pin" },
    profileBranchRule(role) === "none" ? null : { label: copy.branch, value: profile.branch ?? placeholder, icon: "globe" },
    { label: copy.shift, value: shiftName ?? profile.shift ?? placeholder, icon: "briefcase" },
    { ...fixed.role, icon: "role" },
  ];

  const avatar = <Avatar className="account-profile-avatar" url={avatarUrl} fallback={(messages.navigation.roles[role] ?? "?").slice(0, 2)} />;

  return (
    <section className="account-profile-page">
      <header className="account-profile-heading">
        <div><h1>{copy.profileViewTitle}</h1><p>{copy.profileViewDescription}</p></div>
      </header>
      <Card kind="content" className="account-profile-hero" aria-label={messages.navigation.roles[role]}>
        {presence ? (
          <PresenceAvatar locale={locale} messages={messages} status={presence}>{avatar}</PresenceAvatar>
        ) : avatar}
        <div className="account-profile-identity">
          <h2>{name ?? email ?? messages.navigation.roles[role]}</h2>
          <p>{messages.navigation.roles[role]}</p>
          <span className="status tone-brand">{messages.navigation.roles[role]}</span>
          {presence ? <PresenceLine locale={locale} messages={messages} status={presence} /> : null}
          {/* Only while editing (user request 2026-12-21). */}
          {editing ? <ProfilePictureField messages={messages} hasPicture={Boolean(avatarUrl)} /> : null}
        </div>
        {editing ? null : <Link className="btn secondary account-profile-edit-button" href={`${profilePath}?edit=1`} scroll={false}>{copy.profileEdit}</Link>}
      </Card>
      {saved && !editing ? <AuthNotice tone="success">{copy.profileSaved}</AuthNotice> : null}
      <div className="account-profile-grid account-profile-grid--single">
        {editing ? (
          <Card kind="content" className="account-profile-info account-profile-edit" aria-labelledby="profile-edit-title"><header className="panel-head">
              <span className="panel-title-group"><h2 className="panel-title" id="profile-edit-title">{copy.profileEditTitle}</h2><span className="panel-subtitle">{copy.profileEditDescription}</span></span>
            </header><AccountProfileForm locale={locale} messages={messages} branchOptions={branchOptions ?? { ok: false }} shiftOptions={shiftOptions ?? { ok: false }} edit={{ profile, cancelHref: profilePath, lockedBranch: branchLocked, fixed }} role={role} /></Card>
        ) : (
        <details className="panel account-profile-info" open>
          <summary className="panel-head"><span><span className="panel-title">{copy.personalInformation}</span><span className="panel-subtitle">{copy.profileViewDescription}</span></span><span className="account-profile-disclosure" aria-hidden="true">⌄</span></summary>
          <dl>{fields.filter((field) => field !== null).map((field) => <ProfileCell key={field.label} icon={field.icon} label={field.label}>{field.value}</ProfileCell>)}</dl>
        </details>
        )}
      </div>
      {evaluations}
    </section>
  );
}
