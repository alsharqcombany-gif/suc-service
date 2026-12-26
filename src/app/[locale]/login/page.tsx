import { notFound, redirect } from "next/navigation";
import { AuthNotice } from "@/components/auth/auth-notice";
import { AuthScreen } from "@/components/auth/auth-screen";
import { LoginForm } from "@/components/auth/login-form";
import { isAuthErrorCode } from "@/features/auth/errors";
import { keptPasswordFor, rememberedLogin } from "@/features/auth/remember-me";
import { getRoleHomePath, safeNextPath } from "@/features/auth/routes";
import { getCurrentUser } from "@/features/auth/session";
import { getMessages } from "@/i18n/dictionaries";
import Link from "next/link";
import { getLocalizedPath, isLocale } from "@/i18n/config";

const NOTICES = ["signedOut", "passwordUpdated"] as const;

export default async function LoginPage({ params, searchParams }: PageProps<"/[locale]/login">) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();

  const query = await searchParams;
  const next = safeNextPath(query.next) ?? undefined;

  // Signed-in users with an approved role go straight to their dashboard.
  const user = await getCurrentUser().catch(() => null);
  if (user?.role) redirect(next ?? getRoleHomePath(localeParam, user.role));

  const messages = await getMessages(localeParam);
  const auth = messages.auth;
  const initialError = isAuthErrorCode(query.error) ? query.error : undefined;
  const notice = NOTICES.find((key) => key === query.status);

  const name = await rememberedLogin();
  const passwordKept = (await keptPasswordFor(name)) !== undefined;

  return (
    <AuthScreen locale={localeParam} messages={messages} title={auth.login.title} description={auth.login.description}>
      {notice && !initialError && <AuthNotice tone="success">{auth.notices[notice]}</AuthNotice>}
      {/* Forgetting the account starts an empty form. */}
      <LoginForm key={name ?? ""} locale={localeParam} messages={auth} next={next} initialError={initialError} rememberedLogin={name} passwordKept={passwordKept} />
      <p className="auth-switch">
        {auth.login.accountNote} <Link href={getLocalizedPath(localeParam, "register")}>{auth.login.createAccount}</Link>
      </p>
    </AuthScreen>
  );
}
