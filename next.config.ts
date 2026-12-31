import path from "node:path";
import type { NextConfig } from "next";

/**
 * Security headers on every response (production audit v4, 2026-12-16). Conservative on purpose:
 * no script-src policy (Next inline scripts would need nonces), only directives that cannot break the
 * app: no framing (clickjacking), no MIME sniffing, no plugin objects or <base> hijacking, forms post
 * only to this origin, and the browser features the app actually uses limited to this origin
 * (camera: live camera; microphone: voice notes; geolocation: field tracking).
 * HSTS is sent only in production builds so local http development keeps working.
 */
const securityHeaders = [
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(self), microphone=(self), geolocation=(self), payment=(), usb=(), interest-cohort=()" },
  ...(process.env.NODE_ENV === "production" ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }] : []),
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // The deployed version, built into the page and answered by /api/ping: see `page-refresh.ts`. Empty on a local machine.
  env: { APP_VERSION: process.env.VERCEL_DEPLOYMENT_ID ?? process.env.VERCEL_GIT_COMMIT_SHA ?? "" },
  // Development only. The development server hands a page's React debug data out once, so a page opened again from its
  // copy on the device (`public/sw.js`) waited for it for good: shown, but none of its buttons worked (2026-12-31).
  experimental: { reactDebugChannel: false },
  turbopack: {
    root: path.resolve(process.cwd()),
  },
  async headers() {
    return [
      { source: "/(.*)", headers: securityHeaders },
      // The browser asks for a newer service worker every time, so a correction reaches every device at once.
      { source: "/sw.js", headers: [{ key: "Cache-Control", value: "no-cache, no-store, must-revalidate" }] },
    ];
  },
};

export default nextConfig;
