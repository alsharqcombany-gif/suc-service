import { notFound } from "next/navigation";
import { AuthScreen } from "@/components/auth/auth-screen";
import { RegistrationRequestForm } from "@/components/auth/registration-request-form";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";

export default async function RegisterPage({ params }: PageProps<"/[locale]/register">) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();

  const messages = await getMessages(localeParam);
  const auth = messages.auth;

  return (
    <AuthScreen
      locale={localeParam}
      messages={messages}
      path="register"
      title={auth.registration.title}
      description={auth.registration.description}
    >
      <RegistrationRequestForm locale={localeParam} messages={messages} />
    </AuthScreen>
  );
}
