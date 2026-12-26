/**
 * "Remember me" keeps the sign-in name on this device (user request 2026-12-26: type it once; it stays after signing
 * out). Only the name the person typed is kept, in an httpOnly cookie that page scripts cannot read. The password is
 * never stored by the app: the browser's own password manager keeps and fills it (`save-password.ts`).
 */
export const REMEMBERED_LOGIN_COOKIE = "suc-login-name";

/** The longest life browsers allow. Renewed at every sign-in and sign-out, so it does not run out in normal use. */
const MAX_AGE = 400 * 24 * 60 * 60;
/** The longest value the sign-in field is meant for (an email address). */
const MAX_LENGTH = 254;

export function rememberedLoginOptions(secure: boolean) {
  return { path: "/", httpOnly: true, sameSite: "lax", secure, maxAge: MAX_AGE } as const;
}

/** A name that may be kept or shown; undefined for an empty, overlong or altered value. */
export function readRememberedLogin(value: string | undefined): string | undefined {
  const name = value?.trim();
  if (!name || name.length > MAX_LENGTH || /[\u0000-\u001f\u007f]/.test(name)) return undefined;
  return name;
}
