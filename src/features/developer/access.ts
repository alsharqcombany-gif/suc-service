import "server-only";
import { notFound } from "next/navigation";
import { requireUser } from "@/features/auth/session";
import type { Locale } from "@/i18n/config";

/** The Developer's own pages. `support:manage` is held by the Developer alone. */
export async function requireDeveloper(locale: Locale, returnTo: string) {
  const user = await requireUser(locale, { permission: "support:manage", returnTo });
  if (user.role !== "developer") notFound();
  return user;
}
