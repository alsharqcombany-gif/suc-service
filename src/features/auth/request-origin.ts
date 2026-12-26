import "server-only";
import { headers } from "next/headers";

/**
 * Origin of the current request, from `Origin` or the forwarded host headers.
 * Client-controlled: only for sending this same browser on, never for a link given to someone else.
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
