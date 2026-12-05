import { notFound } from "next/navigation";
import { RegistrationPendingScreen } from "@/components/auth/onboarding-screens";
import { normalizeUsername } from "@/features/registration/model";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";

export default async function RegistrationPendingPage({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();
  const { id } = await searchParams;
  // The employee ID assigned at submission; anything malformed is ignored.
  const username = typeof id === "string" ? normalizeUsername(id) : null;

  return <RegistrationPendingScreen locale={localeParam} messages={await getMessages(localeParam)} username={username} />;
}
