#!/usr/bin/env node
/**
 * Provisions the single SUC Services Developer account (system developer and
 * technical support). Developer is a protected system-level role: it cannot be
 * requested, approved, or assigned from the application, and Admin approval is
 * not involved.
 *
 *   npm run create-developer
 *
 * Reads NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY, and DEVELOPER_EMAIL from .env.local.
 * - Refuses if any Developer account already exists (exactly one Developer is allowed).
 * - Refuses if the email already belongs to another account (no silent promotion)
 *   or equals ADMIN_EMAIL.
 * - Generates a strong random password and writes it ONLY to .developer-credentials.local
 *   (owner-only permissions, git-ignored). The password is never printed.
 *
 * The app honors the Developer role only for the account whose email equals
 * DEVELOPER_EMAIL, so the same value must be set wherever the app runs.
 */
import { provisionSingleAccount } from "./provisioning.mjs";

await provisionSingleAccount(
  { key: "developer", name: "Developer", max: 1, emailVar: "DEVELOPER_EMAIL", displayName: "Developer", credentialsFile: ".developer-credentials.local" },
  { reservedEmailVars: ["ADMIN_EMAIL"] },
);
