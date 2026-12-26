import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

/**
 * "Remember me" also keeps the password on this device (user decision 2026-12-26: many people forget it minutes after
 * creating the account). It is encrypted by the server (AES-256-GCM) in an httpOnly cookie: page scripts cannot read
 * it, the device alone cannot decrypt it, and it is never sent back to the page or stored on the server. It works only
 * with the name it was kept for, and stops working when the password is changed.
 */
export const KEPT_PASSWORD_COOKIE = "suc-login-key";

/** Renewed at every sign-in and sign-out; a device left unused forgets the password. */
export const KEPT_PASSWORD_MAX_AGE = 90 * 24 * 60 * 60;

const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;
/** Everything is padded to this, so the cookie's length says nothing about the password's. */
const PADDED_LENGTH = 1024;

/** A key of its own, derived from the server's secret: replacing that secret makes every kept password unreadable. */
function keyFrom(secret: string): Buffer {
  return Buffer.from(hkdfSync("sha256", secret, "", "suc kept password v1", 32));
}

/** undefined when it cannot be kept (no secret, or longer than any real sign-in). */
export function sealPassword(secret: string | undefined, login: string, password: string): string | undefined {
  const text = JSON.stringify([login, password]);
  if (!secret || !login || !password || Buffer.byteLength(text) > PADDED_LENGTH) return undefined;
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", keyFrom(secret), iv, { authTagLength: TAG_BYTES });
  const plain = Buffer.alloc(PADDED_LENGTH, " ");
  plain.write(text);
  const sealed = Buffer.concat([cipher.update(plain), cipher.final()]);
  return `${VERSION}.${Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64url")}`;
}

/** undefined for a missing, altered or foreign value. */
export function openPassword(secret: string | undefined, value: string | undefined): { login: string; password: string } | undefined {
  if (!secret || !value?.startsWith(`${VERSION}.`)) return undefined;
  const data = Buffer.from(value.slice(VERSION.length + 1), "base64url");
  if (data.length !== IV_BYTES + TAG_BYTES + PADDED_LENGTH) return undefined;
  try {
    const decipher = createDecipheriv("aes-256-gcm", keyFrom(secret), data.subarray(0, IV_BYTES), { authTagLength: TAG_BYTES });
    decipher.setAuthTag(data.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    const text = Buffer.concat([decipher.update(data.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString("utf8");
    const [login, password] = JSON.parse(text) as unknown[];
    return typeof login === "string" && typeof password === "string" ? { login, password } : undefined;
  } catch {
    return undefined;
  }
}
