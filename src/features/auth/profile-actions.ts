"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { defaultLocale, isLocale } from "@/i18n/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getRoleHomePath } from "./routes";
import { authorize, effectiveRoleOf, serverBranchId } from "./session";
import { parseAccountProfile, PROFILE_FIELDS, profileFieldError, readAccountProfile, withProfileField, type AccountProfile, type ProfileError, type ProfileField } from "./profile";
import { findShiftChoice } from "@/features/availability/model";
import { listWorkShifts, pickShift, reportAvailabilityError } from "@/features/availability/server";
import { loadBranchOptions } from "@/features/branches/server";
import { keepTourOpen } from "@/features/tour/server";
import { isInternalEmail } from "@/features/registration/model";
import { isSakakaBranchName, profileBranchRule, SAKAKA_ALL_BRANCHES_LABEL } from "@/lib/roles";
import type { User } from "@supabase/supabase-js";

export type ProfileFormState = Readonly<{ error?: ProfileError }> | undefined;

function read(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

/**
 * The branch an account can no longer change (user decision 2026-12-09): every
 * role except Admin keeps the branch it first chose. The server-held branch
 * wins; profiles completed before it existed fall back to their stored id.
 */
function lockedBranchIdOf(user: Pick<User, "email" | "app_metadata" | "user_metadata">): string | null {
  if (effectiveRoleOf(user) === "admin") return null;
  return serverBranchId(user.app_metadata) ?? serverBranchId({ branch_id: readAccountProfile(user.user_metadata)?.branchId });
}

/** The account was registered with a mobile number and signs in with it: its profile keeps that number. */
function hasRegisteredPhone(user: Pick<User, "email" | "app_metadata">): boolean {
  const phone = user.app_metadata?.contact_phone;
  return isInternalEmail(user.email) && typeof phone === "string" && phone.trim() !== "";
}

/**
 * A Car Wash account belongs to every Sakaka branch and picks none (user decision 2026-12-19): its
 * stored branch is the one it already holds if that is a Sakaka branch, else the first Sakaka
 * branch by name (only an anchor for branch-scoped checks), shown as "all Sakaka branches".
 */
async function carWashBranch(heldBranchId: string | null): Promise<{ id: string; name: string } | undefined | "failed"> {
  const { data, error } = await createSupabaseAdminClient().from("branches").select("id,name").order("name").limit(1000);
  if (error) return "failed";
  const sakaka = ((data ?? []) as { id: string; name: string }[]).filter((branch) => isSakakaBranchName(branch.name));
  const anchor = sakaka.find((branch) => branch.id === heldBranchId) ?? sakaka[0];
  return anchor ? { id: anchor.id, name: SAKAKA_ALL_BRANCHES_LABEL } : undefined;
}

/**
 * The form sends the id of a choice of one of the Admin's shifts (`shiftChoices`; user request 2026-12-20): the person is put on
 * it, which decides when they are Working. Text is accepted only when it is the shift already saved
 * (nothing changes), or when it matches a shift currently defined by the Admin.
 */
async function resolveShift(userId: string, value: string, saved: string | undefined): Promise<{ name: string } | { error: ProfileError }> {
  if (value === saved) return { name: value };
  try {
    const choice = findShiftChoice(await listWorkShifts(), value);
    if (!choice || !(await pickShift(userId, choice))) return { error: "invalidShift" };
    return { name: choice.shift.names[defaultLocale] };
  } catch (error) {
    reportAvailabilityError("profile", error);
    return { error: "failed" };
  }
}

/**
 * Validates the submitted profile and stores it in the user's own Auth
 * metadata, and the branch in server-held `app_metadata.branch_id`, which
 * scopes branch data (users cannot write app_metadata).
 */
async function persistProfile(formData: FormData): Promise<ProfileFormState> {
  let supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>;
  let user: User;
  let registeredPhone: string | null = null;
  try {
    supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return { error: "forbidden" };
    user = data.user;
  } catch {
    return { error: "failed" };
  }
  if (hasRegisteredPhone(user)) registeredPhone = String(user.app_metadata.contact_phone).trim();

  const role = effectiveRoleOf(user);
  if (!role) return { error: "forbidden" };
  const branchRule = profileBranchRule(role);
  const lockedBranchId = branchRule === "none" ? null : lockedBranchIdOf(user);
  const carWash = branchRule === "allSakaka";
  const parsed = parseAccountProfile({
    birthDate: read(formData, "birthDate"),
    phone: registeredPhone ?? read(formData, "phone"),
    nationality: read(formData, "nationality"),
    address: read(formData, "address"),
    city: read(formData, "city"),
    // A locked branch ignores whatever the form sent.
    // A Car Wash account has no branch to choose (every Sakaka branch).
    branch: carWash ? SAKAKA_ALL_BRANCHES_LABEL : lockedBranchId ?? read(formData, "branch"),
    shift: read(formData, "shift"),
    idNumber: read(formData, "idNumber"),
  }, role);
  if ("error" in parsed) return { error: parsed.error };

  // undefined: no branch (a role without one, or an Admin who chose none).
  let branch: { id: string; name: string } | undefined;
  if (branchRule === "none") {
    branch = undefined;
  } else if (carWash) {
    const held = await carWashBranch(lockedBranchId);
    if (held === "failed") return { error: "failed" };
    if (!held) return { error: "invalidBranch" };
    branch = held;
  } else if (lockedBranchId) {
    // The kept branch, even if it was deactivated since.
    const { data, error } = await createSupabaseAdminClient().from("branches").select("id,name").eq("id", lockedBranchId).maybeSingle();
    if (error) return { error: "failed" };
    branch = (data as { id: string; name: string } | null) ?? undefined;
    if (!branch) return { error: "invalidBranch" };
  } else if (parsed.profile.branch) {
    // The form submits a branch id; only an active branch from the database is accepted.
    const branches = await loadBranchOptions();
    if (!branches.ok) return { error: "failed" };
    branch = branches.options.find((option) => option.id === parsed.profile.branch);
    if (!branch) return { error: "invalidBranch" };
  }
  // Only an Admin reaches here with no branch chosen (`optional`); every other branch-scoped role was refused above.

  const shift = await resolveShift(user.id, parsed.profile.shift, readAccountProfile(user.user_metadata)?.shift);
  if ("error" in shift) return shift;
  // The submitted branch (an id) is replaced by the resolved branch's name and id, or dropped.
  const profile = { ...parsed.profile, branch: branch?.name, branchId: branch?.id, shift: shift.name };
  if (!branch) { delete profile.branch; delete profile.branchId; }

  try {
    const existingMetadata = user.user_metadata && typeof user.user_metadata === "object"
      ? user.user_metadata
      : {};
    // `profile` replaces the stored one whole, so a cleared address, city or (Admin) branch is removed.
    const { error } = await supabase.auth.updateUser({
      data: { ...existingMetadata, profile },
    });
    if (error) return { error: "failed" };
    // Roles without a branch keep whatever server-held branch they have (they see every branch anyway);
    // an Admin who chose none has it cleared.
    const nextBranchId = branch ? branch.id : branchRule === "optional" ? null : serverBranchId(user.app_metadata);
    if (serverBranchId(user.app_metadata) !== nextBranchId) {
      // app_metadata keys are merged; the role and other keys are kept.
      const admin = await createSupabaseAdminClient().auth.admin.updateUserById(user.id, { app_metadata: { branch_id: nextBranchId } });
      if (admin.error) return { error: "failed" };
      // New tokens carry the branch (Realtime authorization reads it from the JWT).
      await supabase.auth.refreshSession();
    }
  } catch {
    return { error: "failed" };
  }
  return undefined;
}

/** First sign-in: completes the profile once, then opens the user's dashboard. */
export async function saveAccountProfile(_state: ProfileFormState, formData: FormData): Promise<ProfileFormState> {
  const auth = await authorize();
  if (!auth.ok) return { error: "forbidden" };

  const localeValue = read(formData, "locale");
  const locale = isLocale(localeValue) ? localeValue : defaultLocale;

  // First-time completion only; later changes go through saveProfileField.
  if (auth.user.profile) redirect(getRoleHomePath(locale, auth.user.role));

  // Before the details: once they are saved, only the tour's own record says it still has to be finished.
  await keepTourOpen(auth.user);
  const result = await persistProfile(formData);
  if (result?.error) return result;
  redirect(getRoleHomePath(locale, auth.user.role));
}

/**
 * Profile page "Edit": saves one detail as soon as it is changed (user decision 2026-12-26: no Save button). Only that
 * detail is checked and replaced, so a save never touches the others. The values live in the user's own Auth metadata
 * and are not used for authorization; the shift also sets when the person is Working. Returns why it was refused.
 */
export async function saveProfileField(field: ProfileField, value: string): Promise<ProfileError | null> {
  const auth = await authorize();
  if (!auth.ok) return "forbidden";
  // The arguments come from the browser.
  if (!PROFILE_FIELDS.includes(field) || typeof value !== "string") return "failed";
  const role = auth.user.role;
  const refused = profileFieldError(field, value, role);
  if (refused) return refused;

  try {
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.getUser();
    if (error || !data.user) return "forbidden";
    const user = data.user;
    const saved = readAccountProfile(user.user_metadata);
    // A profile that was never completed goes through the first-sign-in form instead.
    if (!saved || user.id !== auth.user.id) return "forbidden";

    let profile: AccountProfile;
    /** undefined: the server-held branch stays as it is. */
    let branchId: string | null | undefined;
    if (field === "branch") {
      if (lockedBranchIdOf(user)) return "invalidBranch";
      const withoutBranch = { ...saved };
      delete withoutBranch.branch;
      delete withoutBranch.branchId;
      profile = withoutBranch;
      branchId = null;
      if (value.trim()) {
        const branches = await loadBranchOptions();
        if (!branches.ok) return "failed";
        const branch = branches.options.find((option) => option.id === value.trim());
        if (!branch) return "invalidBranch";
        profile = { ...withoutBranch, branch: branch.name, branchId: branch.id };
        branchId = branch.id;
      }
    } else if (field === "shift") {
      const shift = await resolveShift(user.id, value.trim(), saved.shift);
      if ("error" in shift) return shift.error;
      profile = { ...saved, shift: shift.name };
    } else {
      // The number the account registered and signs in with is not changed here.
      if (field === "phone" && hasRegisteredPhone(user)) return "invalidPhone";
      profile = withProfileField(saved, field, value);
    }

    const stored = await supabase.auth.updateUser({ data: { ...user.user_metadata, profile } });
    if (stored.error) return "failed";
    if (branchId !== undefined && serverBranchId(user.app_metadata) !== branchId) {
      // app_metadata keys are merged; the role and other keys are kept.
      const admin = await createSupabaseAdminClient().auth.admin.updateUserById(user.id, { app_metadata: { branch_id: branchId } });
      if (admin.error) return "failed";
      // New tokens carry the branch (Realtime authorization reads it from the JWT).
      await supabase.auth.refreshSession();
    }
  } catch {
    return "failed";
  }
  revalidatePath("/[locale]/account/profile", "page");
  return null;
}
