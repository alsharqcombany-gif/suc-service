import { notFound, redirect } from "next/navigation";
import { isLocale } from "@/i18n/config";

/** Keep old bookmarks working; registration approvals live in Notifications. */
export default async function RegistrationRequestsRedirect({ params }: { params: Promise<{ locale: string }> }) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  redirect(`/${locale}/notifications`);
}
