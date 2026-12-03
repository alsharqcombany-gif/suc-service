import { notFound } from "next/navigation";
import { RegistrationPendingScreen } from "@/components/auth/onboarding-screens";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";

export default async function RegistrationPendingPage({ params }: { params: Promise<{ locale: string }> }) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();

  return <RegistrationPendingScreen locale={localeParam} messages={await getMessages(localeParam)} />;
}
