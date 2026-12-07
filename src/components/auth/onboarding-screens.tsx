import Link from "next/link";
import { AuthScreen } from "@/components/auth/auth-screen";
import type { AccountProfile } from "@/features/auth/profile";
import { getLocalizedPath, type Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import type { SystemRoleKey } from "@/lib/roles";
import { loginPath } from "@/features/auth/routes";
import { AccountProfileForm, type BranchOptionsResult } from "./account-profile-form";
import { AuthNotice } from "./auth-notice";

type OnboardingScreenProps = Readonly<{ locale: Locale; messages: Messages }>;

/** Shown after submission: no account exists until Admin approves the request. */
export function RegistrationPendingScreen({ locale, messages, username }: OnboardingScreenProps & Readonly<{ username: string | null }>) {
  const copy = messages.onboarding;
  const auth = messages.auth;

  return (
    <AuthScreen locale={locale} messages={messages} title={copy.pendingTitle} description={copy.pendingDescription}>
      {username && (
        <p className="notice tone-success" role="status">
          {copy.assignedUsername} <strong dir="ltr">{username}</strong>
        </p>
      )}
      <p className="notice tone-info" role="note">{auth.registration.note}</p>
      <div className="form-actions">
        <Link className="btn primary" href={loginPath(locale)}>{auth.registration.backToLogin}</Link>
        <Link className="btn secondary" href={getLocalizedPath(locale, "register")}>{copy.backToRegister}</Link>
      </div>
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
  /** Completed profile: show the edit form instead of the details. */
  editing?: boolean;
  /** Completed profile: confirm a successful save. */
  saved?: boolean;
}>;

export function AccountProfileScreen({ locale, messages, role, profile, name, email, phone, branchOptions, editing = false, saved = false }: AccountProfileScreenProps) {
  const copy = messages.onboarding;
  if (!profile) {
    return (
      <AuthScreen locale={locale} messages={messages} title={copy.profileTitle} description={copy.profileDescription} cardClassName="account-profile-completion-card">
        <AccountProfileForm locale={locale} messages={messages} initialPhone={phone} branchOptions={branchOptions ?? { ok: false }} />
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
    { label: copy.shift, value: profile?.shift ?? placeholder, icon: "briefcase" },
  ];

  return (
    <section className="account-profile-page">
      <header className="account-profile-heading">
        <div><h1>{copy.profileViewTitle}</h1><p>{copy.profileViewDescription}</p></div>
      </header>
      <section className="account-profile-hero panel" aria-label={messages.navigation.roles[role]}>
        <div className="account-profile-avatar" aria-hidden="true">{(messages.navigation.roles[role] ?? "?").slice(0, 2)}</div>
        <div className="account-profile-identity">
          <h2>{name ?? email ?? messages.navigation.roles[role]}</h2>
          <p>{messages.navigation.roles[role]}</p>
          <span className="status tone-brand">{messages.navigation.roles[role]}</span>
        </div>
        {editing ? null : <Link className="btn secondary account-profile-edit-button" href={`${profilePath}?edit=1`}>{copy.profileEdit}</Link>}
      </section>
      {saved && !editing ? <AuthNotice tone="success">{copy.profileSaved}</AuthNotice> : null}
      <div className="account-profile-grid account-profile-grid--single">
        {editing ? (
          <section className="panel account-profile-info account-profile-edit" aria-labelledby="profile-edit-title">
            <header className="panel-head">
              <span className="panel-title-group"><h2 className="panel-title" id="profile-edit-title">{copy.profileEditTitle}</h2><span className="panel-subtitle">{copy.profileEditDescription}</span></span>
            </header>
            <AccountProfileForm locale={locale} messages={messages} branchOptions={branchOptions ?? { ok: false }} edit={{ profile, cancelHref: profilePath }} />
          </section>
        ) : (
        <details className="panel account-profile-info" open>
          <summary className="panel-head"><span><span className="panel-title">{copy.personalInformation}</span><span className="panel-subtitle">{copy.profileViewDescription}</span></span><span className="account-profile-disclosure" aria-hidden="true">⌄</span></summary>
          <dl>{fields.map((field) => <div key={field.label}><span className="account-profile-icon" aria-hidden="true">{field.icon === "mail" ? "✉" : field.icon === "phone" ? "⌕" : field.icon === "calendar" ? "▦" : field.icon === "pin" ? "⌖" : field.icon === "globe" ? "◎" : "▣"}</span><dt>{field.label}</dt><dd>{field.value}</dd></div>)}<div><span className="account-profile-icon" aria-hidden="true">▤</span><dt>{locale === "ar" ? "الدور الوظيفي" : "Role"}</dt><dd>{messages.navigation.roles[role]}</dd></div></dl>
        </details>
        )}
      </div>
      {role === "admin" && (
        <section className="panel account-profile-add-card" aria-label={locale === "ar" ? "بطاقات التقييم" : "Evaluation cards"}>
          <header className="panel-head"><h2 className="panel-title">{locale === "ar" ? "تقييمات الأداء" : locale === "hi" ? "प्रदर्शन मूल्यांकन" : locale === "ur" ? "کارکرد کی جانچ" : "Performance evaluations"}</h2></header>
          <div className="account-profile-add-card-body">
            <button className="btn secondary account-profile-add-card-button" type="button">
              <span aria-hidden="true">＋</span>{locale === "ar" ? "إضافة كارد" : "Add a card"}
            </button>
          </div>
        </section>
      )}
    </section>
  );
}
