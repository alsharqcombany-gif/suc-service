const E164 = /^\+[1-9][0-9]{7,14}$/;

/**
 * Normalizes a mobile number to E.164. Saudi local forms are accepted:
 * `05XXXXXXXX` and `5XXXXXXXX` become `+9665XXXXXXXX`; `00…` becomes `+…`.
 * Egyptian mobiles (Egypt is the temporary test region, see
 * `features/tracking/config.ts`) are accepted the same way: `01[0125]XXXXXXXX`
 * and `201[0125]XXXXXXXX` become `+201[0125]XXXXXXXX`, so a number registered
 * as `+20…` also signs in when typed in its local form.
 * Returns null when the result is not a valid E.164 number.
 */
export function normalizePhone(value: string): string | null {
  if (value.length > 32) return null;
  let phone = value.trim().replace(/[\s\-().]/g, "");
  if (phone.startsWith("00")) phone = `+${phone.slice(2)}`;
  else if (/^05[0-9]{8}$/.test(phone)) phone = `+966${phone.slice(1)}`;
  else if (/^5[0-9]{8}$/.test(phone)) phone = `+966${phone}`;
  else if (/^9665[0-9]{8}$/.test(phone)) phone = `+${phone}`;
  else if (/^01[0125][0-9]{8}$/.test(phone)) phone = `+20${phone.slice(1)}`;
  else if (/^201[0125][0-9]{8}$/.test(phone)) phone = `+${phone}`;
  return E164.test(phone) ? phone : null;
}

/** Saudi country code: every phone field starts with it. */
export const SAUDI_DIAL_CODE = "+966";

/**
 * Where the caret of a phone field belongs when it stands before or inside the country code, so that the number is
 * typed after it (user report 2026-12-30); null when it may stay. A selection stays, so the whole can be replaced.
 */
export function caretAfterDialCode(value: string, start: number | null, end: number | null): number | null {
  const code = SAUDI_DIAL_CODE.length;
  return value.startsWith(SAUDI_DIAL_CODE) && start !== null && start === end && start < code ? code : null;
}

/** Erasing one character too many leaves the country code whole; erasing everything still can, to write another one. */
export function keepDialCode(before: string, after: string): string {
  return before.startsWith(SAUDI_DIAL_CODE) && after === SAUDI_DIAL_CODE.slice(0, -1) ? SAUDI_DIAL_CODE : after;
}

/**
 * A phone number as shown and saved everywhere (user request 2026-12-26): always with its country code, so
 * `0556998547` is `+966556998547`. Besides mobiles, Saudi landlines (`011XXXXXXX`) and a local zero typed after
 * the code (`+966 055…`) are handled. A number of no known form is kept as it was written.
 */
export function formatPhone(value: string): string {
  const compact = value.trim().replace(/[\s\-().]/g, "").replace(/^(?:\+|00)?9660(?=[1-9][0-9]{8}$)/, SAUDI_DIAL_CODE);
  if (/^01[1-7][0-9]{7}$/.test(compact)) return `${SAUDI_DIAL_CODE}${compact.slice(1)}`;
  if (/^9661[1-7][0-9]{7}$/.test(compact)) return `+${compact}`;
  return normalizePhone(compact) ?? value.trim();
}

/** False only for a `+966` number without exactly nine digits after the code. */
export function isCompleteSaudiPhone(value: string): boolean {
  const phone = formatPhone(value).replace(/[\s\-().]/g, "");
  return !phone.startsWith(SAUDI_DIAL_CODE) || /^\+966[1-9][0-9]{8}$/.test(phone);
}

/** Digits of a phone number without the leading zeros, so 050… finds +96650…; Arabic-Indic digits count. */
export function phoneDigits(value: string): string {
  return value.replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660)).replace(/\D/g, "").replace(/^0+/, "");
}

/** Whether a typed search is (part of) this phone number, in its local or international form. */
export function matchesPhone(query: string, phone: string | null): boolean {
  // Only a query that looks like a phone number is compared by its digits.
  const digits = /^[+\d٠-٩ ()-]+$/.test(query) ? phoneDigits(query) : "";
  return digits !== "" && phone !== null && phoneDigits(phone).includes(digits);
}
