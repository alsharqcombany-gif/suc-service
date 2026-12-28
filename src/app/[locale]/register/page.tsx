import Link from "next/link";
import { notFound } from "next/navigation";
import { AuthScreen } from "@/components/auth/auth-screen";
import { RegistrationRequestForm } from "@/components/auth/registration-request-form";
import { loadControls } from "@/features/controls/server";
import { getMessages } from "@/i18n/dictionaries";
import { getLocalizedPath, isLocale } from "@/i18n/config";

export default async function RegisterPage({ params }: PageProps<"/[locale]/register">) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();

  const [messages, { registration: open }] = await Promise.all([getMessages(localeParam), loadControls()]);
  const auth = messages.auth;

  return (
    <AuthScreen
      locale={localeParam}
      messages={messages}
     
      title={auth.registration.title}
      description={open ? auth.registration.description : auth.errors.registrationClosed}
    >
      {open ? <RegistrationRequestForm locale={localeParam} messages={messages} /> : <Link className="btn primary" href={getLocalizedPath(localeParam, "login")}>{auth.registration.backToLogin}</Link>}
    </AuthScreen>
  );
}
