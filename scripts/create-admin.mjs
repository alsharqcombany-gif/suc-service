#!/usr/bin/env node
/**
 * Provisions the single SUC Services Admin account ("Ali").
 *
 *   npm run create-admin
 *
 * Reads NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SECRET_KEY, and ADMIN_EMAIL from .env.local.
 * - Refuses if any Admin account already exists (exactly one Admin is allowed).
 * - Refuses if the email already belongs to another account (no silent promotion).
 * - Generates a strong random password and writes it ONLY to .admin-credentials.local
 *   (owner-only permissions, git-ignored). The password is never printed.
 */
import { provisionSingleAccount } from "./provisioning.mjs";

await provisionSingleAccount(
  { key: "admin", name: "Admin", max: 1, emailVar: "ADMIN_EMAIL", displayName: "Ali", credentialsFile: ".admin-credentials.local" },
  { reservedEmailVars: ["DEVELOPER_EMAIL"] },
);
