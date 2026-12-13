"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { HeaderSearchBox } from "@/components/layout/dashboard-header";
import { HeaderLocaleSwitcher } from "@/components/i18n/header-locale-switcher";
import { AccountSwitch } from "@/components/view-as/account-switch";
import { signOut } from "@/features/auth/actions";
import type { CurrentUser } from "@/features/auth/session";
import { fetchProfileMenuContext } from "@/features/header/actions";
import type { PageHeaderContext } from "@/features/header/server";
import { getLocalizedPath, type Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{
  locale: Locale;
  messages: Messages;
  user: CurrentUser;
  /** The profile page is open. */
  active: boolean;
  /** Name and role · branch shown on the card. */
  name: string;
  detail: string | null;
  /** Called when a link in the menu is followed (closes the mobile drawer). */
  onNavigate: () => void;
}>;

const MENU_ID = "sidebar-profile-menu";

/**
 * The sidebar profile card and its menu (user request 2026-12-12): the general
 * controls that the page headers carried (search, language, "Switch account")
 * plus the profile and sign out. Notifications are reached from the sidebar
 * link (removed from the menu at the user's request). "Switch account" choices
 * load on first open (`fetchProfileMenuContext`).
 */
export function ProfileMenu({ locale, messages, user, active, name, detail, onNavigate }: Props) {
  const [open, setOpen] = useState(false);
  // undefined: not loaded yet; null: could not be loaded.
  const [context, setContext] = useState<PageHeaderContext | null | undefined>(undefined);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || context !== undefined) return;
    let current = true;
    void fetchProfileMenuContext(locale).then((value) => { if (current) setContext(value); }, () => { if (current) setContext(null); });
    return () => { current = false; };
  }, [open, context, locale]);

  // In the drawer the menu opens in place (small screens); bring all of it into view.
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => menuRef.current?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    // A dialog opened from the menu ("Switch account") lives inside it: keep the menu while one is open.
    const dialogOpen = () => Boolean(rootRef.current?.querySelector("dialog[open]"));
    const onPointerDown = (event: PointerEvent) => {
      if (!dialogOpen() && !rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || dialogOpen()) return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  function navigate() {
    setOpen(false);
    onNavigate();
  }

  return (
    <div className="profile sidebar-profile" ref={rootRef}>
      <div className="profile-menu" id={MENU_ID} ref={menuRef} hidden={!open} aria-busy={open && context === undefined ? true : undefined}>
        <div className="profile-menu-search">
          <HeaderSearchBox messages={messages} />
        </div>
        {context?.viewAs !== undefined ? (
          <div className="profile-menu-switch">
            <AccountSwitch messages={messages} options={context.viewAs} />
          </div>
        ) : null}
        <div className="profile-menu-item profile-menu-locale">
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></svg>
          <span>{messages.common.languageLabel}</span>
          <span className="intro-icon-group"><HeaderLocaleSwitcher label={messages.common.languageLabel} locale={locale} /></span>
        </div>
        <Link className={`profile-menu-item${active ? " active" : ""}`} href={getLocalizedPath(locale, "account-profile")} aria-current={active ? "page" : undefined} onClick={navigate}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></svg>
          <span>{messages.onboarding.profileViewTitle}</span>
        </Link>
        <form className="profile-menu-signout" action={signOut}>
          <input type="hidden" name="locale" value={locale} />
          <button className="profile-menu-item danger" type="submit">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 4h3a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-3M10 17l5-5-5-5M15 12H4" /></svg>
            <span>{messages.auth.signOut}</span>
          </button>
        </form>
      </div>
      <button
        ref={buttonRef}
        className={`sidebar-profile-link${active ? " active" : ""}`}
        type="button"
        aria-label={`${messages.navigation.accountMenu}: ${name}`}
        aria-expanded={open}
        aria-controls={MENU_ID}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="avatar" aria-hidden="true">{(user.name ?? user.email ?? "?").charAt(0).toUpperCase()}</span>
        <span>
          <strong>{name}</strong>
          <small>{detail}</small>
        </span>
        <svg className="profile-menu-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 15 6-6 6 6" /></svg>
      </button>
    </div>
  );
}
