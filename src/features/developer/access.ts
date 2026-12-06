import "server-only";
import { notFound } from "next/navigation";
import { requireUser } from "@/features/auth/session";
import type { Locale } from "@/i18n/config";

/** Developer pages are system-private even though Developer holds all business permissions. */
export async function requireDeveloper(locale: Locale, returnTo: string) {
  const user = await requireUser(locale, { permission: "dashboard:admin", returnTo });
  if (user.role !== "developer") notFound();
  return user;
}
