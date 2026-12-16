/**
 * Shared logic for provisioning the single-holder system accounts
 * (`npm run create-admin`, `npm run create-developer`).
 *
 * Runs only on the operator's machine with the server-only SUPABASE_SECRET_KEY.
 * Passwords are generated here, written only to an owner-only, git-ignored
 * credentials file, and never printed.
 */
import { randomInt } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const PASSWORD_LENGTH = 28;

export function fail(message) {
  console.error(`✖ ${message}`);
  process.exit(1);
}

export function normalizeEmail(value) {
  return (value ?? "").trim().toLowerCase();
}

export function generatePassword(length = PASSWORD_LENGTH) {
  const sets = ["ABCDEFGHJKLMNPQRSTUVWXYZ", "abcdefghijkmnopqrstuvwxyz", "23456789", "!@#$%^&*()-_=+[]{}?"];
  const all = sets.join("");
  const chars = sets.map((set) => set[randomInt(set.length)]);
  while (chars.length < length) chars.push(all[randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join("");
}

/** True when a user's app_metadata.role is this role (key such as "developer" or display name such as "Developer"). */
export function holdsRole(user, role) {
  const value = user?.app_metadata?.role;
  return value === role.key || value === role.name;
}

/**
 * Pure pre-flight check. Returns an error message, or null when the account
 * may be created. Enforces: a valid email, at most `role.max` holders of the
 * role, no reuse of an existing account (no silent promotion), and no sharing
 * of an email reserved for another single-holder role.
 */
export function checkProvisioning({ users, email, role, reservedEmails = [] }) {
  if (!EMAIL_PATTERN.test(email)) return `Set ${role.emailVar} in .env.local to the ${role.name}'s email address.`;
  if (reservedEmails.map(normalizeEmail).includes(email)) {
    return `${role.emailVar} must differ from the email of the other system accounts.`;
  }
  const holders = users.filter((user) => holdsRole(user, role));
  if (holders.length >= role.max) {
    return `A ${role.name} account already exists (${holders.map((user) => user.email).join(", ")}). Only ${role.max} ${role.name} is allowed.`;
  }
  if (users.some((user) => normalizeEmail(user.email) === email)) {
    return `${email} already has an account. Refusing to promote an existing account automatically.`;
  }
  return null;
}

async function listAllUsers(admin) {
  const users = [];
  for (let page = 1; ; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) fail(`Could not list users: ${error.message}`);
    users.push(...data.users);
    if (data.users.length < 1000) return users;
  }
}

/**
 * Creates the single account for `role` = { key, name, max, emailVar, displayName, credentialsFile }.
 * `reservedEmailVars` names env variables whose emails this account must not reuse.
 */
export async function provisionSingleAccount(role, { reservedEmailVars = [] } = {}) {
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secretKey = process.env.SUPABASE_SECRET_KEY;
  const email = normalizeEmail(process.env[role.emailVar]);
  const credentialsFile = resolve(process.cwd(), role.credentialsFile);

  if (!url) fail("NEXT_PUBLIC_SUPABASE_URL is missing from .env.local.");
  if (!secretKey) fail("SUPABASE_SECRET_KEY is missing from .env.local (Supabase → Project Settings → API Keys → Secret keys).");
  if (existsSync(credentialsFile)) fail(`${credentialsFile} already exists. Store or delete it before creating a ${role.name}.`);

  const { createClient } = await import("@supabase/supabase-js");
  const admin = createClient(url, secretKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const users = await listAllUsers(admin);

  const reservedEmails = reservedEmailVars.map((name) => process.env[name]).filter(Boolean);
  const problem = checkProvisioning({ users, email, role, reservedEmails });
  if (problem) fail(problem);

  const password = generatePassword();
  // Supabase Auth enforces unique emails, so a concurrent second run fails here instead of creating a duplicate.
  const { data, error } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: role.displayName },
    app_metadata: { role: role.key, full_name: role.displayName },
  });
  if (error || !data.user) fail(`Could not create the ${role.name} account: ${error?.message ?? "unknown error"}`);

  writeFileSync(
    credentialsFile,
    [
      `# SUC Services ${role.name} credentials. Move them to a password manager, then delete this file.`,
      `name=${role.displayName}`,
      `email=${email}`,
      `password=${password}`,
      "",
    ].join("\n"),
    { mode: 0o600, flag: "wx" },
  );

  console.log(`✔ ${role.name} account created: ${role.displayName} <${email}> (id ${data.user.id}).`);
  console.log(`  The password was written to ${credentialsFile} (owner-only, git-ignored). It was not printed.`);
}
