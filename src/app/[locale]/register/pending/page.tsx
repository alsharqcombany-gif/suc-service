import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { RegistrationPendingScreen } from "@/components/auth/onboarding-screens";
import { getCurrentUser } from "@/features/auth/session";
import { deviceTokenHash, REGISTRATION_DEVICE_COOKIE, type DeviceRegistrationStatus } from "@/features/registration/device";
import { getRegistrationService, reportRegistrationError } from "@/features/registration/server";
import { getMessages } from "@/i18n/dictionaries";
import { getLocalizedPath, isLocale } from "@/i18n/config";

/**
 * The pending registration page, and the only page a browser waiting on a
 * request can open (see `proxy.ts`). The request's status is read on the
 * server from the httpOnly device cookie; the page never trusts the client.
 * The assigned employee ID is never displayed (user decision 2026-12-08); old
 * links that still carry `?id=` are redirected to the bare page.
 */
export default async function RegistrationPendingPage({ params, searchParams }: { params: Promise<{ locale: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { locale: localeParam } = await params;
  if (!isLocale(localeParam)) notFound();
  if (Object.keys(await searchParams).length > 0) redirect(getLocalizedPath(localeParam, "register-pending"));

  const token = (await cookies()).get(REGISTRATION_DEVICE_COOKIE)?.value;
  let status: DeviceRegistrationStatus | null = null;
  if (token !== undefined) {
    // Already signed in (e.g. another tab finished the approval): nothing to wait for.
    if (await getCurrentUser().catch(() => null)) redirect("/");
    const hash = deviceTokenHash(token);
    status = "none";
    if (hash) {
      try {
        status = await getRegistrationService().deviceStatus(hash);
      } catch (error) {
        reportRegistrationError("pendingPage", error);
        // Keep waiting; the page checks again shortly.
        status = "pending";
      }
    }
  }

  return <RegistrationPendingScreen locale={localeParam} messages={await getMessages(localeParam)} status={status} />;
}
