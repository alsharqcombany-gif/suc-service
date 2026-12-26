import { resolveRoleFromAppMetadata } from "./permissions";
import { foldSearchText } from "../../lib/search-text";

type NamedAccount = Readonly<{ email: string | null; app_metadata: Record<string, unknown> }>;

const nameKey = (value: unknown) => (typeof value === "string" ? foldSearchText(value).replace(/\s+/g, " ") : "");

/**
 * The Auth email of the only staff account with this name, for signing in with the name shown in the system (user
 * decision 2026-12-26); null when there is none, or more than one. Letter case, spaces and Arabic spelling variants do
 * not matter. Only the server-held name counts: its owner cannot change it. Admin and Developer are left out: their
 * names are easy to guess, and they sign in with their email.
 */
export function loginEmailByName(accounts: readonly NamedAccount[], typed: string): string | null {
  const key = nameKey(typed);
  if (!key) return null;
  const matches = accounts.filter((account) => {
    const role = resolveRoleFromAppMetadata(account.app_metadata);
    return role !== null && role !== "admin" && role !== "developer" && nameKey(account.app_metadata.full_name) === key;
  });
  return matches.length === 1 ? matches[0].email : null;
}
