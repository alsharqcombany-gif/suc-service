/**
 * Maps Supabase Auth errors to a small set of user-facing codes. Messages are
 * localized in `auth.errors`. Raw provider messages are never shown, and
 * invalid email vs. wrong password are deliberately indistinguishable.
 */
export const AUTH_ERROR_CODES = [
  "invalidCredentials",
  "emailNotConfirmed",
  "rateLimited",
  "missingFields",
  "invalidEmail",
  "passwordTooShort",
  "passwordMismatch",
  "weakPassword",
  "samePassword",
  "sessionExpired",
  "linkInvalid",
  "recoveryCodeInvalid",
  "recoveryExpired",
  "recoveryWaiting",
  "noRole",
  "pendingApproval",
  "accountSuspended",
  "invalidName",
  "passwordTooLong",
  "invalidRole",
  "invalidPhone",
  "contactRequired",
  "invalidIdentifier",
  "phoneLoginUnavailable",
  "setupRequired",
  "unavailable",
] as const;

export type AuthErrorCode = (typeof AUTH_ERROR_CODES)[number];

export function isAuthErrorCode(value: unknown): value is AuthErrorCode {
  return typeof value === "string" && AUTH_ERROR_CODES.some((code) => code === value);
}

type ProviderError = { code?: string; status?: number; name?: string } | null | undefined;

export function mapAuthError(error: ProviderError): AuthErrorCode {
  if (!error) return "unavailable";
  switch (error.code) {
    case "invalid_credentials":
    case "user_not_found":
      return "invalidCredentials";
    // A suspended or closed account (2026-12-24): "service unavailable" sent people to try again later.
    case "user_banned":
      return "accountSuspended";
    case "email_not_confirmed":
      return "emailNotConfirmed";
    case "over_request_rate_limit":
    case "over_email_send_rate_limit":
      return "rateLimited";
    case "phone_provider_disabled":
      return "phoneLoginUnavailable";
    case "weak_password":
      return "weakPassword";
    case "same_password":
      return "samePassword";
    case "session_expired":
    case "session_not_found":
    case "refresh_token_not_found":
    case "refresh_token_already_used":
    case "reauthentication_needed":
      return "sessionExpired";
    case "otp_expired":
    case "flow_state_expired":
    case "flow_state_not_found":
    case "bad_code_verifier":
      return "linkInvalid";
  }
  if (error.status === 429) return "rateLimited";
  return "unavailable";
}

/**
 * What the person who asked for a reset email is told. Supabase refuses to email the same account twice within a
 * minute, and fails when the email cannot be delivered, but only for addresses that have an account: saying so
 * would tell anyone which addresses do. Those are answered like a sent email (and logged by the caller).
 */
export function resetRequestAnswer(error: ProviderError): "sent" | "rateLimited" | "unavailable" {
  if (!error) return "sent";
  if (error.code === "over_request_rate_limit") return "rateLimited";
  // The Auth server did not answer at all: the same for every address.
  if (error.name === "AuthRetryableFetchError") return "unavailable";
  return "sent";
}

export const MIN_PASSWORD_LENGTH = 8;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateEmail(email: string): AuthErrorCode | null {
  if (!email) return "missingFields";
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) return "invalidEmail";
  return null;
}

export function validateNewPassword(password: string, confirmation: string): AuthErrorCode | null {
  if (!password || !confirmation) return "missingFields";
  if (password.length < MIN_PASSWORD_LENGTH) return "passwordTooShort";
  if (password !== confirmation) return "passwordMismatch";
  return null;
}
