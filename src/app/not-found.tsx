import { cookies, headers } from "next/headers";
import { LOCALE_COOKIE, resolveLocale } from "@/features/auth/clean-routes";
import { getDirection } from "@/i18n/config";
import { STATUS_TEXT } from "@/i18n/status-text";

/** An address that leads nowhere, or `notFound()`: in the reader's language, with a way home. */
export default async function NotFound() {
  const locale = resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value, (await headers()).get("accept-language"));
  const text = STATUS_TEXT[locale];
  return (
    <div className="suc-ds page-status" lang={locale} dir={getDirection(locale)}>
      <main className="page-status-card">
        <h1>{text.missingTitle}</h1>
        <p>{text.missingDescription}</p>
        <div className="page-status-actions">
          {/* A full load on purpose: it starts clean. */}
          {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
          <a className="btn primary" href="/">{text.home}</a>
        </div>
      </main>
    </div>
  );
}
