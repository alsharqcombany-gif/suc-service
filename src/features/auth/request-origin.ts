import "server-only";
import { headers } from "next/headers";

/**
 * Origin of the current request, from `Origin` or the forwarded host headers.
 * Only for URLs the identity provider re-checks against its redirect allow list
 * (password reset, invitations). Links the app emails itself must use
 * `trustedAppOrigin()` instead, because these headers are client-controlled.
 */
export async function requestOrigin(): Promise<string | null> {
  const headerList = await headers();
  const origin = headerList.get("origin");
  if (origin) {
    try {
      return new URL(origin).origin;
    } catch {
      return null;
    }
  }
  const host = headerList.get("x-forwarded-host") ?? headerList.get("host");
  const proto = headerList.get("x-forwarded-proto") ?? "http";
  return host ? `${proto}://${host}` : null;
}

/**
 * Origin for links in emails the app sends itself. In production it must come
 * from the server-only `APP_ORIGIN` setting, never from request headers (a
 * forged Host header would otherwise send tokens to another site).
 */
export async function trustedAppOrigin(): Promise<string | null> {
  const configured = process.env.APP_ORIGIN?.trim();
  if (configured) {
    try {
      return new URL(configured).origin;
    } catch {
      return null;
    }
  }
  return process.env.NODE_ENV === "production" ? null : requestOrigin();
}
