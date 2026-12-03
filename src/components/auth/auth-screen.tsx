import Link from "next/link";
import Image from "next/image";
import type { ReactNode } from "react";
import logo from "../../../assets/suc-logo-brand-transparent.png";
import { getLocalizedPath, type AppPath, type Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { LocaleSwitcher } from "@/components/i18n/locale-switcher";

type AuthScreenProps = Readonly<{
  locale: Locale;
  messages: Messages;
  path: AppPath;
  title: string;
  description: string;
  cardClassName?: string;
  children: ReactNode;
}>;

/** Shared shell for sign-in and password screens (brand, language picker, card). */
export function AuthScreen({ locale, messages, path, title, description, cardClassName, children }: AuthScreenProps) {
  return (
    <main className="suc-ds auth-page" data-locale={locale}>
      <header className="auth-toolbar">
        <Link className="auth-brand" href={getLocalizedPath(locale, "dashboard")} aria-label={messages.appName}>
          <Image src={logo} alt={messages.appName} priority />
        </Link>
        <LocaleSwitcher locale={locale} path={path} label={messages.common.languageLabel} />
      </header>
      <section className="auth-main" aria-labelledby="auth-title">
        <div className={cardClassName ? `auth-card ${cardClassName}` : "auth-card"}>
          <h1 id="auth-title">{title}</h1>
          <p className="auth-description">{description}</p>
          {children}
        </div>
      </section>
    </main>
  );
}
