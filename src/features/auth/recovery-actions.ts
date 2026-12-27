"use server";

import { redirect } from "next/navigation";
import { defaultLocale, getLocalizedPath, isLocale } from "@/i18n/config";
import type { AuthFormState } from "./actions";
import type { AuthErrorCode } from "./errors";
import { acceptRecoveryCode, createRecoveryCode, forgetRecoveryAccount, recoveryAccount, recoveryRequestWait, refuseRecovery, requestRecovery } from "./recovery-server";
import type { RecoveryCreateResult, RecoveryRefuseResult } from "./recovery";

/** Admin or Developer: a one-time code for one account, shown once (checked in `createRecoveryCode`). */
export async function createRecoveryCodeAction(userId: string): Promise<RecoveryCreateResult> {
  return createRecoveryCode(typeof userId === "string" ? userId : "");
}

/** Admin or Developer: the account's owner did not ask for this (checked in `refuseRecovery`). */
export async function refuseRecoveryAction(id: string): Promise<RecoveryRefuseResult> {
  return refuseRecovery(typeof id === "string" ? id : "");
}

const text = (formData: FormData, name: string) => { const value = formData.get(name); return typeof value === "string" ? value : ""; };
const localeOf = (formData: FormData) => { const locale = text(formData, "locale"); return isLocale(locale) ? locale : defaultLocale; };

/** "Forgot password", first step: asks for a code. The same page then asks for it. */
export async function askRecoveryCode(_state: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const identifier = text(formData, "identifier").trim().slice(0, 254);
  const result = await requestRecovery(identifier);
  if (result !== "ok") return { error: result, email: identifier };
  redirect(getLocalizedPath(localeOf(formData), "forgot-password"));
}

/** Second step: the code. A right one opens the new password form on this device. */
export async function submitRecoveryCode(_state: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const account = await recoveryAccount();
  // Its time is over: back to the first step.
  if (!account) redirect(getLocalizedPath(localeOf(formData), "forgot-password"));
  const result = await acceptRecoveryCode(account, text(formData, "code"));
  if (result !== "ok") return { error: result };
  redirect(getLocalizedPath(localeOf(formData), "reset-password"));
}

export type RecoveryRepeatState = Readonly<{ sent: true } | { sent: false; error: AuthErrorCode }> | undefined;

/** "Ask again" on the code step: the same account, without typing it again (user request 2026-12-27). */
export async function repeatRecoveryRequest(_state: RecoveryRepeatState, formData: FormData): Promise<RecoveryRepeatState> {
  const account = await recoveryAccount();
  if (!account) redirect(getLocalizedPath(localeOf(formData), "forgot-password"));
  const result = await requestRecovery(account);
  return result === "ok" ? { sent: true } : { sent: false, error: result };
}

/** "Change account": from the code step back to the first one; not while this device must wait, so it can still enter a code that arrives. */
export async function restartRecovery(formData: FormData): Promise<void> {
  if ((await recoveryRequestWait()) === 0) await forgetRecoveryAccount();
  redirect(getLocalizedPath(localeOf(formData), "forgot-password"));
}
