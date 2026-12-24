"use server";

import { redirect } from "next/navigation";
import { defaultLocale, getLocalizedPath, isLocale } from "@/i18n/config";
import type { AuthFormState } from "./actions";
import { acceptRecoveryCode, confirmRecovery, createRecoveryCode } from "./recovery-server";
import type { RecoveryConfirmResult, RecoveryCreateResult } from "./recovery";

/** Developer's Users page: a one-time code for one account, shown once (checked in `createRecoveryCode`). */
export async function createRecoveryCodeAction(userId: string): Promise<RecoveryCreateResult> {
  return createRecoveryCode(typeof userId === "string" ? userId : "");
}

/** Admin's account requests: the number the person read out on the phone, or null: it was not them (checked in `confirmRecovery`). */
export async function confirmRecoveryAction(id: string, number: string | null): Promise<RecoveryConfirmResult> {
  return confirmRecovery(typeof id === "string" ? id : "", number === null ? null : typeof number === "string" ? number : "");
}

/** "Forgot password": the code the Developer gave. A right one makes this device show its number and wait for an Admin. */
export async function submitRecoveryCode(_state: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const text = (name: string) => { const value = formData.get(name); return typeof value === "string" ? value : ""; };
  const locale = text("locale");
  const identifier = text("identifier").trim().slice(0, 254);
  const result = await acceptRecoveryCode(identifier, text("code"));
  if (result !== "ok") return { error: result, email: identifier };
  redirect(getLocalizedPath(isLocale(locale) ? locale : defaultLocale, "reset-password"));
}
