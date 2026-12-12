import type { FieldPageKey } from "@/features/field/dashboard";
import type { Messages } from "@/i18n/types";
import type { SystemRoleKey } from "@/lib/roles";

/** Sidebar label and page title of a field page; the Driver's trips page is "My tasks and trips" (2026-12-12). */
export function fieldPageTitle(messages: Messages, page: FieldPageKey, role: SystemRoleKey | null): string {
  return role === "driver" && page === "trips" ? messages.driver.tripsPage : messages.navigation.fieldPages[page];
}
