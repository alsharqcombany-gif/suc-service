"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { defaultLocale, getLocalizedPath, isLocale } from "@/i18n/config";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getRoleHomePath } from "./routes";
import { authorize } from "./session";
import { parseAccountProfile, type ProfileError } from "./profile";
import { loadBranchOptions } from "@/features/branches/server";

export type ProfileFormState = Readonly<{ error?: ProfileError }> | undefined;

function read(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
}

/** Validates the submitted profile and stores it in the user's own Auth metadata. */
async function persistProfile(formData: FormData): Promise<ProfileFormState> {
  const parsed = parseAccountProfile({
    age: read(formData, "age"),
    phone: read(formData, "phone"),
    nationality: read(formData, "nationality"),
    address: read(formData, "address"),
    city: read(formData, "city"),
    branch: read(formData, "branch"),
    shift: read(formData, "shift"),
  });
  if ("error" in parsed) return { error: parsed.error };

  // The form submits a branch id; only an active branch from the database is accepted.
  const branches = await loadBranchOptions();
  if (!branches.ok) return { error: "failed" };
  const branch = branches.options.find((option) => option.id === parsed.profile.branch);
  if (!branch) return { error: "invalidBranch" };
  const profile = { ...parsed.profile, branch: branch.name, branchId: branch.id };

  try {
    const supabase = await createSupabaseServerClient();
    const { data, error: getUserError } = await supabase.auth.getUser();
    if (getUserError || !data.user) return { error: "forbidden" };

    const existingMetadata = data.user.user_metadata && typeof data.user.user_metadata === "object"
      ? data.user.user_metadata
      : {};
    const { error } = await supabase.auth.updateUser({
      data: { ...existingMetadata, profile },
    });
    if (error) return { error: "failed" };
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
 * are not used for authorization.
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
