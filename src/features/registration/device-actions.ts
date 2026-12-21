"use server";

import { redirect } from "next/navigation";
import { loginPath } from "@/features/auth/routes";
import { defaultLocale, isLocale } from "@/i18n/config";
import { deviceTokenHash } from "./device";
import { deviceToken, forgetDevice } from "./device-sync";
import { getRegistrationService, reportRegistrationError } from "./server";

/** Leaves the pending page after a rejection (or an unknown request): forgets the device and opens sign-in. */
export async function dismissRegistrationNotice(formData: FormData): Promise<void> {
  const value = formData.get("locale");
  const locale = typeof value === "string" && isLocale(value) ? value : defaultLocale;
  const hash = deviceTokenHash(await deviceToken());
  if (hash) {
    try {
      await getRegistrationService().acknowledgeRejection(hash);
    } catch (error) {
      reportRegistrationError("acknowledgeRejection", error);
    }
  }
  await forgetDevice();
  redirect(loginPath(locale));
}
