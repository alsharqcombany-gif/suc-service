"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { defaultLocale, getLocalizedPath, isLocale } from "@/i18n/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { getRoleHomePath } from "./routes";
import { authorize, effectiveRoleOf, serverBranchId } from "./session";
import { parseAccountProfile, readAccountProfile, type ProfileError } from "./profile";
import { listWorkShifts, pickShift, reportAvailabilityError } from "@/features/availability/server";
import { loadBranchOptions } from "@/features/branches/server";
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
 * The form sends the id of one of the Admin's shifts (user request 2026-12-20): the person is put on
 * it, which decides when they are Working. Text is accepted only when it is the shift already saved
 * (nothing changes), or when it matches a shift currently defined by the Admin.
 */
async function resolveShift(userId: string, value: string, saved: string | undefined): Promise<{ name: string } | { error: ProfileError }> {
  if (value === saved) return { name: value };
  try {
    const shifts = await listWorkShifts();
    const shift = shifts.find((item) => item.id === value);
    if (!shift || !(await pickShift(userId, shift.id))) return { error: "invalidShift" };
    return { name: shift.names[defaultLocale] };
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
  const contactPhone = user.app_metadata?.contact_phone;
  if (isInternalEmail(user.email) && typeof contactPhone === "string" && contactPhone.trim()) {
    registeredPhone = contactPhone.trim();
  }

  const role = effectiveRoleOf(user);
  if (!role) return { error: "forbidden" };
  const branchRule = profileBranchRule(role);
  const lockedBranchId = branchRule === "none" ? null : lockedBranchIdOf(user);
  const carWash = branchRule === "allSakaka";
  const parsed = parseAccountProfile({
    age: read(formData, "age"),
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

  // First-time completion only; later changes go through updateAccountProfile.
  if (auth.user.profile) redirect(getRoleHomePath(locale, auth.user.role));

  const result = await persistProfile(formData);
  if (result?.error) return result;
  redirect(getRoleHomePath(locale, auth.user.role));
}

/**
 * Profile page "Edit": updates a completed profile with the same validation as
 * first-time completion. The values live in the user's own Auth metadata and
 * are not used for authorization; the shift also sets when the person is Working.
 */
export async function updateAccountProfile(_state: ProfileFormState, formData: FormData): Promise<ProfileFormState> {
  const auth = await authorize();
  if (!auth.ok) return { error: "forbidden" };
  // A profile that was never completed goes through the first-sign-in form instead.
  if (!auth.user.profile) redirect(getLocalizedPath(defaultLocale, "account-profile"));

  const result = await persistProfile(formData);
  if (result?.error) return result;
  revalidatePath("/[locale]/account/profile", "page");
  redirect(`${getLocalizedPath(defaultLocale, "account-profile")}?saved=1`);
}
