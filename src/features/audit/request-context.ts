import { isIP } from "node:net";
import type { AuditDeviceInfo, AuditRequestContext } from "./types";

const MAX_USER_AGENT = 512;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export interface RequestContextOptions {
  /**
   * Number of trusted reverse proxies in front of the app. The client IP is
   * taken from X-Forwarded-For counting this many hops from the right, which
   * the client cannot spoof. 0 ignores X-Forwarded-For entirely.
   * Defaults to the `TRUSTED_PROXY_COUNT` deployment setting (see `trustedProxyCountFromEnv`).
   */
  trustedProxyCount?: number;
}

const MAX_TRUSTED_PROXIES = 5;

/**
 * Trusted reverse proxies from the server-only `TRUSTED_PROXY_COUNT` setting
 * (0–5). Unset or invalid means 0: X-Forwarded-For is then ignored, because
 * without a proxy that overwrites it the client controls the header and could
 * forge audit IPs or dodge the per-IP registration limit (QA-SEC-01). Set it to
 * the number of proxies that append to the header (for example 1 behind a
 * single load balancer) when the deployment is decided.
 */
export function trustedProxyCountFromEnv(value: string | undefined = process.env.TRUSTED_PROXY_COUNT): number {
  if (value === undefined || !/^\d$/.test(value.trim())) return 0;
  return Math.min(Number(value.trim()), MAX_TRUSTED_PROXIES);
}

/** Returns a normalized IP address, or null when the value is not an IP. */
export function normalizeIp(value: string | null | undefined): string | null {
  if (!value) return null;
  let candidate = value.trim();
  // Strip IPv4 port and IPv6 brackets.
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(candidate);
  if (bracketed) candidate = bracketed[1];
  else if (/^\d{1,3}(\.\d{1,3}){3}:\d+$/.test(candidate)) candidate = candidate.replace(/:\d+$/, "");
  if (candidate.toLowerCase().startsWith("::ffff:") && isIP(candidate.slice(7)) === 4) {
    candidate = candidate.slice(7);
  }
  return isIP(candidate) ? candidate : null;
}

export function sanitizeUserAgent(value: string | null | undefined): string | null {
  if (!value) return null;
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  if (!cleaned) return null;
  return cleaned.length > MAX_USER_AGENT ? cleaned.slice(0, MAX_USER_AGENT) : cleaned;
}

export function sanitizeRequestId(value: string | null | undefined): string | null {
  return value && REQUEST_ID_PATTERN.test(value) ? value : null;
}

/** Builds the request part of an audit event from server-side headers. */
export function getAuditRequestContext(headers: Headers, options: RequestContextOptions = {}): AuditRequestContext {
  const trustedProxyCount = options.trustedProxyCount ?? trustedProxyCountFromEnv();
  let ipAddress: string | null = null;
  if (trustedProxyCount > 0) {
    const hops = (headers.get("x-forwarded-for") ?? "")
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    ipAddress = normalizeIp(hops[hops.length - trustedProxyCount]);
  }
  return {
    ipAddress,
    userAgent: sanitizeUserAgent(headers.get("user-agent")),
    requestId: sanitizeRequestId(headers.get("x-request-id")),
  };
}

/** Coarse, dependency-free browser/OS/device classification. */
export function parseUserAgent(userAgent: string | null): AuditDeviceInfo | null {
  if (!userAgent) return null;
  const ua = userAgent;

  let browser: string | null = null;
  if (/bot|crawler|spider|curl|wget|python-requests/i.test(ua)) browser = "Bot/Script";
  else if (/Edg\//.test(ua)) browser = "Edge";
  else if (/OPR\/|Opera/.test(ua)) browser = "Opera";
  else if (/SamsungBrowser\//.test(ua)) browser = "Samsung Internet";
  else if (/Firefox\/|FxiOS\//.test(ua)) browser = "Firefox";
  else if (/Chrome\/|CriOS\//.test(ua)) browser = "Chrome";
  else if (/Safari\//.test(ua)) browser = "Safari";

  let os: string | null = null;
  if (/Windows NT/.test(ua)) os = "Windows";
  else if (/Android/.test(ua)) os = "Android";
  else if (/iPhone|iPad|iPod/.test(ua)) os = "iOS";
  else if (/Mac OS X|Macintosh/.test(ua)) os = "macOS";
  else if (/CrOS/.test(ua)) os = "ChromeOS";
  else if (/Linux/.test(ua)) os = "Linux";

  let deviceType: AuditDeviceInfo["deviceType"] = "unknown";
  if (browser === "Bot/Script") deviceType = "bot";
  else if (/iPad|Tablet/.test(ua) || (/Android/.test(ua) && !/Mobile/.test(ua))) deviceType = "tablet";
  else if (/Mobi|iPhone|iPod/.test(ua)) deviceType = "mobile";
  else if (os) deviceType = "desktop";

  return { browser, os, deviceType };
}
