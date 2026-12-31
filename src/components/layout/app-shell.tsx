"use client";

import { getImageProps } from "next/image";
import Link from "next/link";
import { NavigationTracker } from "./back-link";
import type { ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import sucLogo from "../../../vendor/prime-branch-design/assets/suc-logo.png";

/**
 * The sidebar logo as one optimized rendition (384 px wide: the mark is at most
 * 180 CSS px, so this covers 2x screens) with no `srcset`. Chromium keeps every
 * <img srcset> registered for viewport changes, and because the shell is
 * rendered by each page, each navigation's old sidebar (≈700 DOM nodes) stayed
 * in memory through its logo (measured 2026-12-16).
 */
const BRAND_LOGO = (() => {
  const { props } = getImageProps({ src: sucLogo, alt: "SUC Services", width: 180, height: Math.round((180 * sucLogo.height) / sucLogo.width), priority: true });
  const { srcSet: _unused, ...rest } = props;
  void _unused;
  return rest;
})();
import type { Locale } from "@/i18n/config";
import {
  ADMIN_PAGE_KEYS,
  FOLLOWUP_PAGE_KEYS,
  APPLICATIONS_PAGE_KEYS,
  SUPERVISOR_PAGE_KEYS,
  DEVELOPER_PAGE_KEYS,
  getDeveloperPagePath,
  getAdminPagePath,
  getFollowupPagePath,
  getApplicationsPagePath,
  getSupervisorPagePath,
  getLocalizedPath,
  type AdminPageKey,
  type FollowupPageKey,
  type ApplicationsPageKey,
  type SupervisorPageKey,
  type DeveloperPageKey,
} from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { isFieldRole, type SystemRoleKey } from "@/lib/roles";
import { VIEW_AS_EXIT_PATH } from "@/features/view-as/model";
import { fieldNavigation, type FieldPageKey } from "@/features/field/dashboard";
import { fieldPageTitle } from "@/components/layout/field-page-title";
import { getRoleHomePath, getSupportPath } from "@/features/auth/routes";
import { badgeText, type NavBadgeKey } from "@/features/navigation/model";
import { useNavBadges } from "@/components/layout/nav-badges";
import { useLiveConnection } from "@/components/layout/live-connection";
import { useLivePage } from "@/components/layout/live-updates";
import { livePageAreas } from "@/features/live/model";
import type { CurrentUser } from "@/features/auth/session";
import { AuthSessionListener } from "@/components/auth/auth-session-listener";
import { ProfileMenu } from "@/components/layout/profile-menu";
import { FieldAccessProvider } from "@/components/supervisor/field-tracking";
import { mayWrite } from "@/features/auth/permissions";
import { useNotificationPulse } from "@/components/layout/notification-pulse";
import { NotificationPopups } from "@/components/layout/notification-popups";
import type { PulseArrival } from "@/features/notifications/model";
import { HeaderBellCount, HeaderInbox, HeaderInboxProvider } from "@/components/layout/header-inbox";
import { GlobalSearchProvider } from "@/components/layout/global-search";
import { MobileTopbarSearch } from "@/components/layout/mobile-topbar-search";
import type { FeedLinkSection } from "@/components/admin/feed-item-href";
import { OfflineBar } from "@/components/offline/offline-bar";
import { OfflineProvider, type OfflineSetup } from "@/components/offline/offline-provider";
import { TermsWatch } from "@/components/terms/terms-watch";
import { TourSession } from "@/components/tour/tour-session";
import { ViewOnlyProvider } from "./view-only";
import { useContentText } from "@/components/i18n/content-text";

type AppShellProps = Readonly<{
  children: ReactNode;
  locale: Locale;
  messages: Messages;
  activeRole?: SystemRoleKey;
  activeAdminPage?: AdminPageKey | null;
  activeFollowupPage?: FollowupPageKey | "dashboard";
  /** Active page of the Applications Department (2026-12-22). */
  activeApplicationsPage?: ApplicationsPageKey | "dashboard";
  activeSupervisorPage?: SupervisorPageKey | "dashboard";
  activeDeveloperPage?: DeveloperPageKey;
  activeProfile?: boolean;
  /** The Admin's Settings page is open. */
  activeSettings?: boolean;
  /** The page that follows the agreements to the terms is open (Admin, Developer). */
  activeTerms?: boolean;
  /** Active page of the shared field-staff dashboard (Worker and Driver). */
  activeFieldPage?: FieldPageKey;
  /** Server-verified user. Navigation only mirrors server permissions; it does not enforce them. */
  user: CurrentUser;
  /** An active task is open (Worker, Driver): no navigation, search, inbox or pop-ups, only the page. */
  taskOnly?: boolean;
  /** Offline work for this account (`page-shell.tsx`); null where it is off. */
  offline?: OfflineSetup | null;
  /** The Developer closed the system to staff (`page-shell.tsx`); told to the Admin and the Developer, who still see it. */
  maintenance?: boolean;
}>;

function AdminNavigationIcon({ page }: Readonly<{ page: AdminPageKey }>) {
  switch (page) {
    case "dashboard":
      return <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>;
    case "branches":
      return <><path d="M20 10c0 5-8 11-8 11S4 15 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.5" /></>;
    case "notifications":
      return <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" /><path d="M10 21h4" /></>;
    case "reports":
      return <><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /><rect x="2.5" y="10" width="3" height="10" rx=".5" /><rect x="8.5" y="4" width="3" height="16" rx=".5" /><rect x="14.5" y="13" width="3" height="7" rx=".5" /></>;
    case "trips":
      return <><path d="m3 6 6-3 6 3 6-3v15l-6 3-6-3-6 3V6Z" /><path d="M9 3v15M15 6v15" /></>;
    case "saved":
      return <path d="M6 3h12v18l-6-4-6 4V3Z" />;
    case "communications":
      return <><path d="M20 11.5a7.5 7.5 0 0 1-8 7.5 8.8 8.8 0 0 1-3.5-.7L4 20l1.2-3.5A7.2 7.2 0 0 1 4 12a7.5 7.5 0 0 1 8-7.5 7.5 7.5 0 0 1 8 7Z" /><path d="M8 12h.01M12 12h.01M16 12h.01" /></>;
    case "excellence":
      return <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z" />;
    case "vault":
      return <><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="12" cy="12" r="3.5" /><path d="M12 8.5V7M12 17v-1.5M15.5 12H17M7 12h1.5M7 20v1.5M17 20v1.5" /></>;
    case "support":
      return <><path d="M4 13v-2a8 8 0 0 1 16 0v2" /><rect x="3" y="12" width="4" height="7" rx="2" /><rect x="17" y="12" width="4" height="7" rx="2" /><path d="M17 19a5 3 0 0 1-5 3h-2" /></>;
  }
  return null;
}

function FollowupNavigationIcon({ page }: Readonly<{ page: FollowupPageKey | "dashboard" }>) {
  if (page === "vehicles") return <><path d="M3 13h18l-2-6H5l-2 6Z" /><path d="M5 13v5h2m10 0h2v-5M7 18h10" /><circle cx="7" cy="15" r="1" /><circle cx="17" cy="15" r="1" /></>;
  if (page === "worker-evaluation") return <><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z" /></>;
  if (page === "maintenance-centers") return <><path d="M14.5 6.5a4 4 0 0 0-5 5L4 17l3 3 5.5-5.5a4 4 0 0 0 5-5l-2.5 2.5-3-3 2.5-2.5Z" /></>;
  const map: Record<Exclude<FollowupPageKey, "vehicles" | "worker-evaluation" | "maintenance-centers"> | "dashboard", AdminPageKey> = {
    dashboard: "dashboard", notifications: "notifications", trips: "trips", saved: "saved", communications: "communications", support: "support",
  };
  return <AdminNavigationIcon page={map[page]} />;
}

function ApplicationsNavigationIcon({ page }: Readonly<{ page: ApplicationsPageKey | "dashboard" }>) {
  if (page === "drivers") return <><circle cx="9" cy="7" r="4" /><path d="M3 21v-1.5A5.5 5.5 0 0 1 8.5 14H10" /><circle cx="17" cy="17" r="4" /><circle cx="17" cy="17" r="1" /><path d="M17 13v3M13.5 18.5l2.6-1M20.5 18.5l-2.6-1" /></>;
  const map: Record<Exclude<ApplicationsPageKey, "drivers"> | "dashboard", AdminPageKey> = {
    dashboard: "dashboard", trips: "trips", notifications: "notifications", communications: "communications", support: "support",
  };
  return <AdminNavigationIcon page={map[page]} />;
}

function SupervisorNavigationIcon({ page }: Readonly<{ page: SupervisorPageKey | "dashboard" }>) {
  if (page === "maintenance-cards") return <><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4V2h6v2M9 9h6M9 13h6M9 17h3" /></>;
  if (page === "workshops") return <><path d="M14.5 6.5a4 4 0 0 0-5 5L4 17l3 3 5.5-5.5a4 4 0 0 0 5-5l-2.5 2.5-3-3 2.5-2.5Z" /></>;
  if (page === "trips") return <><path d="M3 13h18l-2-6H5l-2 6Z" /><path d="M5 13v5h2m10 0h2v-5M7 18h10" /><circle cx="7" cy="15" r="1" /><circle cx="17" cy="15" r="1" /></>;
  if (page === "bank-account") return <><path d="M3 10 12 4l9 6" /><path d="M5 10v8M9.5 10v8M14.5 10v8M19 10v8M3 20h18" /></>;
  if (page === "inventory") return <><path d="m12 3 8 4.5v9L12 21l-8-4.5v-9L12 3Z" /><path d="m4 7.5 8 4.5 8-4.5M12 12v9" /></>;

  const icons: Record<Exclude<SupervisorPageKey, "maintenance-cards" | "workshops" | "trips" | "bank-account" | "inventory"> | "dashboard", AdminPageKey> = {
    dashboard: "dashboard",
    communications: "communications",
    notifications: "notifications",
    support: "support",
  };
  return <AdminNavigationIcon page={icons[page]} />;
}

function SettingsIcon() {
  return <><path d="M4 7h9M19 7h1M4 17h1M11 17h9" /><circle cx="16" cy="7" r="3" /><circle cx="8" cy="17" r="3" /></>;
}

function DeveloperNavigationIcon({ page }: Readonly<{ page: DeveloperPageKey }>) {
  if (page === "notifications") return <AdminNavigationIcon page="notifications" />;
  if (page === "users") return <><path d="M16 20v-1.5a4.5 4.5 0 0 0-4.5-4.5h-3A4.5 4.5 0 0 0 4 18.5V20" /><circle cx="10" cy="7" r="4" /><path d="M20 20v-1.5a4.5 4.5 0 0 0-3-4.25M16 3.2a4 4 0 0 1 0 7.6" /></>;
  if (page === "settings") return <SettingsIcon />;
  if (page === "activity") return <><path d="M3 12h4l3-8 4 16 3-8h4" /></>;
  if (page === "tables") return <><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M3 9.5h18M3 15h18M9 9.5V20" /></>;
  return <><rect x="3" y="3" width="8" height="8" rx="1.5" /><rect x="13" y="3" width="8" height="5" rx="1.5" /><rect x="13" y="10" width="8" height="11" rx="1.5" /><rect x="3" y="13" width="8" height="8" rx="1.5" /></>;
}

function FieldNavigationIcon({ page }: Readonly<{ page: FieldPageKey }>) {
  if (page === "work") return <><path d="M8 6h13M8 12h13M8 18h13" /><path d="m3 6 1 1 2-2M3 12l1 1 2-2M3 18l1 1 2-2" /></>;
  if (page === "excellence") return <path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9L12 3Z" />;
  if (page === "trips") return <><path d="M4 19 20 5M5 5h5v5M19 19h-5v-5" /><circle cx="5" cy="19" r="2" /><circle cx="19" cy="5" r="2" /></>;
  if (page === "vehicle") return <><path d="M3 13h18l-2-6H5l-2 6Z" /><path d="M5 13v5h2m10 0h2v-5M7 18h10" /><circle cx="7" cy="15" r="1" /><circle cx="17" cy="15" r="1" /></>;
  if (page === "notifications") return <><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" /><path d="M10 21h4" /></>;
  if (page === "communications") return <AdminNavigationIcon page="communications" />;
  if (page === "support") return <><path d="M4 13v-2a8 8 0 0 1 16 0v2" /><rect x="3" y="12" width="4" height="7" rx="2" /><rect x="17" y="12" width="4" height="7" rx="2" /><path d="M17 19a5 3 0 0 1-5 3h-2" /></>;
  return <><rect x="3" y="3" width="7" height="7" rx="1.5" /><rect x="14" y="3" width="7" height="7" rx="1.5" /><rect x="3" y="14" width="7" height="7" rx="1.5" /><rect x="14" y="14" width="7" height="7" rx="1.5" /></>;
}

/**
 * Below this width the sidebar is an off-canvas drawer opened from the mobile
 * top bar. Must match the `max-width: 1023px` breakpoint in `responsive.css`.
 */
const DRAWER_QUERY = "(max-width: 1023px)";

/** A sidebar counter, red on every item (user request 2026-12-17); nothing when there is nothing to count. */
function NavCount({ value, label }: Readonly<{ value: number | null | undefined; label: string }>) {
  const text = badgeText(value);
  if (!text) return null;
  return <span className="nav-badge alert" aria-label={label.replace("{count}", String(value))}>{text}</span>;
}

/** The frame of a page, with offline work around all of it: the menu, the sign-out and the page itself use it. */
export function AppShell({ offline = null, ...props }: AppShellProps) {
  return <OfflineProvider setup={offline} messages={props.messages.offline}><ShellFrame {...props} /></OfflineProvider>;
}

function ShellFrame({ children, locale, messages, activeRole, activeAdminPage = "dashboard", activeFollowupPage = "dashboard", activeApplicationsPage = "dashboard", activeSupervisorPage = "dashboard", activeDeveloperPage, activeProfile = false, activeSettings = false, activeTerms = false, activeFieldPage, user, taskOnly = false, maintenance = false }: Omit<AppShellProps, "offline">) {
  const tx = useContentText();
  const currentRole = activeRole ?? user.role ?? "followup";
  // Changes made by others show at once (user request 2026-12-21): the badges, the feed, and the page itself.
  useLiveConnection({ id: user.id, role: user.role, branchId: user.branchId, viewed: Boolean(user.viewedBy) });
  const livePage = currentRole === "admin" || currentRole === "developer" ? activeAdminPage : currentRole === "followup" ? activeFollowupPage : currentRole === "applications" ? activeApplicationsPage : currentRole === "supervisor" ? activeSupervisorPage : activeFieldPage;
  useLivePage(livePageAreas(currentRole, activeProfile || activeSettings || activeTerms || activeDeveloperPage || (activeFieldPage === "support") ? null : livePage));
  // Every other sidebar badge (2026-12-17): one request for the role's counts, checked on the server.
  const badges = useNavBadges(user.role !== null && !taskOnly, user.id, user.role);
  const supportUnread = badges?.support ?? 0;
  // Unread notifications and messages for every role with a notifications feed, with the alert sound (not while viewing another account).
  const feedEnabled = !taskOnly && (user.permissions.includes("notifications:operational") || user.permissions.includes("notifications:own"));
  // New items also pop up (2026-12-14): urgent ones as a red banner that stays longer.
  const [arrival, setArrival] = useState<PulseArrival[] | null>(null);
  const pulse = useNotificationPulse(feedEnabled, user.id, !user.viewedBy, setArrival);
  // Readers who review accounts also count the open account requests (the page's Accounts tab), as the header bell does.
  const accountRequests = badges?.accountRequests ?? 0;
  const notificationsBadge = (
    <NavCount
      value={(pulse?.unread ?? 0) + accountRequests}
      label={accountRequests > 0
        ? [pulse?.unread ? messages.notificationsCenter.unreadBadge.replace("{count}", String(pulse.unread)) : null, messages.navigation.badges.accountRequests.replace("{count}", String(accountRequests))].filter(Boolean).join(locale === "ar" || locale === "ur" ? "، " : ", ")
        : messages.notificationsCenter.unreadBadge}
    />
  );
  // Red like the notifications badge (user requirement 2026-12-15): unread messages must stand out.
  const messagesBadge = <NavCount value={pulse?.messages} label={messages.notificationsCenter.unreadMessagesBadge} />;
  const sharedNavCount = (page: string) => (page === "notifications" ? notificationsBadge : page === "communications" ? messagesBadge : page === "support" ? supportBadge : null);
  /** A page's own badge (rules in `features/navigation/model.ts`), else the shared ones. */
  const badge = (key: NavBadgeKey, label: string) => <NavCount value={badges?.[key]} label={label} />;
  const badgeLabels = messages.navigation.badges;
  /** The Developer's own pages; Settings comes last, like the Admin's. */
  const developerLink = (page: DeveloperPageKey) => {
    const active = activeDeveloperPage === page;
    return (
      <Link className={active ? "active" : ""} href={getDeveloperPagePath(locale, page)} aria-current={active ? "page" : undefined} key={page} onClick={() => setMobileOpen(false)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><DeveloperNavigationIcon page={page} /></svg>
        {messages.navigation.developerPages[page]}{page === "users" ? badge("accountRequests", badgeLabels.accountRequests) : page === "notifications" ? badge("systemEvents", badgeLabels.systemEvents) : null}
      </Link>
    );
  };
  const adminNavCount = (page: AdminPageKey) => {
    switch (page) {
      case "trips": return badge("onTheRoad", badgeLabels.onTheRoad);
      case "excellence": return badge("evaluationRequests", badgeLabels.evaluationRequests);
      default: return sharedNavCount(page);
    }
  };
  const followupNavCount = (page: FollowupPageKey | "dashboard") => {
    switch (page) {
      case "vehicles": return badge("vehiclesNeedingAction", badgeLabels.vehiclesNeedingAction);
      case "worker-evaluation": return badge("pendingReviews", badgeLabels.pendingReviews);
      case "maintenance-centers": return badge("lateWorkshops", badgeLabels.lateWorkshops);
      case "trips": return badge("onTheRoad", badgeLabels.onTheRoad);
      default: return sharedNavCount(page);
    }
  };
  const applicationsNavCount = (page: ApplicationsPageKey | "dashboard") => (page === "trips" ? badge("onTheRoad", badgeLabels.onTheRoad) : page === "dashboard" ? null : sharedNavCount(page));
  const supervisorNavCount = (page: SupervisorPageKey | "dashboard") => {
    const labels = messages.supervisor.nav;
    switch (page) {
      case "dashboard": return badge("newTasks", badgeLabels.newTasks);
      case "maintenance-cards": return badge("openCards", labels.openCards);
      case "workshops": return badge("lateWorkshops", labels.lateWorkshops);
      default: return sharedNavCount(page);
    }
  };
  const fieldNavCount = (page: FieldPageKey) => (page === "dashboard" ? badge("newTasks", badgeLabels.newTasks) : sharedNavCount(page));
  const profileBranch = tx(user.profile?.branch)?.trim() || null;
  const profileName = user.name ?? messages.navigation.roles[user.role ?? currentRole];
  const profileDetail = user.role ? [messages.navigation.roles[user.role], profileBranch].filter(Boolean).join(" · ") : null;
  const fieldRole = isFieldRole(user.role) ? user.role : null;
  const supportBadge = <NavCount value={supportUnread} label={messages.supportPage.unreadCount} />;
  // Worker and Driver share the field navigation; Developer has its own console navigation.
  const onSupportPage = activeFieldPage === "support"
    || (activeRole === "admin" && activeAdminPage === "support")
    || (activeRole === "followup" && activeFollowupPage === "support")
    || (activeRole === "applications" && activeApplicationsPage === "support")
    || (activeRole === "supervisor" && activeSupervisorPage === "support")
    || (user.role === "developer" && activeAdminPage === "support");
  const onDeveloperMessages = user.role === "developer" && activeAdminPage === "communications" && !activeDeveloperPage;
  const [mobileOpen, setMobileOpen] = useState(false);
  const [desktopClosed, setDesktopClosed] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const drawerCloseRef = useRef<HTMLButtonElement>(null);
  const drawerOpen = isMobileViewport && mobileOpen;

  useEffect(() => {
    const mediaQuery = window.matchMedia(DRAWER_QUERY);
    const updateViewport = () => {
      setIsMobileViewport(mediaQuery.matches);
      // Leaving the drawer layout (rotation, resize) never leaves a hidden drawer "open".
      if (!mediaQuery.matches) setMobileOpen(false);
    };

    updateViewport();
    mediaQuery.addEventListener("change", updateViewport);
    return () => mediaQuery.removeEventListener("change", updateViewport);
  }, []);

  useEffect(() => {
    if (!mobileOpen) return;

    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMobileOpen(false);
    };

    window.addEventListener("keydown", closeOnEscape);
    // Android's Back closes the open menu, not the page (dialogs already do this by themselves).
    const { CloseWatcher } = window as { CloseWatcher?: new () => EventTarget & { destroy(): void } };
    const watcher = CloseWatcher ? new CloseWatcher() : null;
    watcher?.addEventListener("close", () => setMobileOpen(false));
    return () => {
      window.removeEventListener("keydown", closeOnEscape);
      watcher?.destroy();
    };
  }, [mobileOpen]);

  // Drawer focus and scroll: move focus into the drawer, lock the page behind it,
  // and return focus to the menu button when it closes.
  useEffect(() => {
    if (!drawerOpen) return;
    const root = document.documentElement;
    root.classList.add("suc-drawer-open");
    drawerCloseRef.current?.focus();
    const menuButton = menuButtonRef.current;
    return () => {
      root.classList.remove("suc-drawer-open");
      if (menuButton && document.activeElement && (document.activeElement === document.body || document.getElementById("app-sidebar")?.contains(document.activeElement))) menuButton.focus();
    };
  }, [drawerOpen]);

  const isExpanded = isMobileViewport ? mobileOpen : !desktopClosed;
  const shellClassName = [
    "suc-ds",
    `locale-${locale}`,
    drawerOpen && "mobile-sidebar-open",
    // The desktop collapse state never applies to the drawer layout.
    desktopClosed && !isMobileViewport && "sidebar-closed",
  ]
    .filter(Boolean)
    .join(" ");

  function toggleSidebar() {
    if (isMobileViewport) {
      setMobileOpen((open) => !open);
    } else {
      setDesktopClosed((closed) => !closed);
    }
  }

  /** Who has agreed to the terms (user request 2026-12-30): the Admin and the Developer. */
  const termsLink = (
    <Link className={activeTerms ? "active" : ""} href={getLocalizedPath(locale, "terms-approvals")} aria-current={activeTerms ? "page" : undefined} onClick={() => setMobileOpen(false)}>
      <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l5 5v13H6V3Z" /><path d="M14 3v5h5M9 13.5l2 2 4-4" /></svg>
      {messages.terms.approvals.title}
    </Link>
  );

  if (taskOnly) {
    return (
      <div className={`suc-ds locale-${locale} sidebar-closed`}>
        <AuthSessionListener locale={locale} />
        <TermsWatch copy={messages.terms.gate} locale={locale} userId={user.viewedBy?.id ?? user.id} />
        <div className="workspace">
          <main><OfflineBar /><FieldAccessProvider messages={messages} userId={user.id}>{children}</FieldAccessProvider></main>
        </div>
      </div>
    );
  }

  return (
    <div className={shellClassName}>
      <NavigationTracker />
      <TermsWatch copy={messages.terms.gate} locale={locale} userId={user.viewedBy?.id ?? user.id} />
      {/* First-use tour (user request 2026-12-28). Not beside an active task: the tour goes on once it is finished. */}
      <TourSession user={user} hasProfile={user.profile !== null} locale={locale} messages={messages} />
      {/* Header bell and chat icon (2026-12-13): the same pulse as the sidebar badges, for roles with a notifications feed.
          Around the whole shell so the mobile top bar (2026-12-14) and the page headers share it. */}
      <HeaderInboxProvider value={feedEnabled ? { locale, pulse, linkSection: feedLinkSection(currentRole), canChat: user.permissions.includes("communications:manage") } : null}>
      <HeaderBellCount.Provider value={badges?.systemEvents ?? 0}>
      <GlobalSearchProvider value={user.role ? { locale, messages, role: user.role } : null}>
      <AuthSessionListener locale={locale} />
      {/* Phones and tablets: app bar with the menu button (hidden on desktop by CSS); name and role, no logo (user request 2026-12-14). */}
      <header className="mobile-topbar" inert={drawerOpen}>
        <button
          ref={menuButtonRef}
          className="mobile-menu-button"
          type="button"
          aria-controls="app-sidebar"
          aria-expanded={drawerOpen}
          aria-label={messages.navigation.openMenu}
          onClick={() => setMobileOpen(true)}
        >
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16" /></svg>
          {/* Unread support tickets are counted on the drawer's Support link; the dot says there is something there. */}
          {supportUnread > 0 ? <span className="mobile-menu-dot" aria-hidden="true" /> : null}
        </button>
        <Link className="mobile-topbar-brand" href={user.role ? getRoleHomePath(locale, user.role) : getLocalizedPath(locale, "dashboard")} aria-label={`${messages.appName} — ${messages.navigation.dashboard}`}>
          <span className="mobile-topbar-copy">
            <strong>SUC Services</strong>
            <span>{messages.navigation.roles[currentRole]}</span>
          </span>
        </Link>
        {/* Phones and tablets (user request 2026-12-14): search, bell, chat and the account menu live in the bar;
            the page header capsule and the drawer's profile card are hidden at this width (responsive.css). */}
        <div className="mobile-topbar-actions">
          <MobileTopbarSearch messages={messages} />
          <div className="mobile-topbar-inbox"><HeaderInbox messages={messages} fallbackHref={user.role === "developer" ? getDeveloperPagePath(locale, "notifications") : undefined} /></div>
          <ProfileMenu
            variant="topbar"
            locale={locale}
            messages={messages}
            user={user}
            active={activeProfile}
            name={profileName}
            detail={profileDetail}
            onNavigate={() => setMobileOpen(false)}
          />
        </div>
      </header>
      <div className="sidebar-backdrop" hidden={!drawerOpen} aria-hidden="true" onClick={() => setMobileOpen(false)} />
      <aside className="sidebar" id="app-sidebar">
        <button ref={drawerCloseRef} className="sidebar-close" type="button" aria-label={messages.navigation.closeMenu} onClick={() => setMobileOpen(false)}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>
        </button>
        <Link className="brand" href={user.role ? getRoleHomePath(locale, user.role) : getLocalizedPath(locale, "dashboard")} aria-label={`${messages.appName} — ${messages.navigation.dashboard}`}>
          <span className="brand-mark">
            {/* eslint-disable-next-line @next/next/no-img-element, jsx-a11y/alt-text -- one fixed rendition, see BRAND_LOGO */}
            <img {...BRAND_LOGO} />
          </span>
          <span className="brand-copy">
            <strong>SUC Services</strong>
            <span>{messages.navigation.roles[currentRole]}</span>
          </span>
        </Link>

        <nav className="nav" aria-label={messages.navigation.label}>
          {user.role === "developer" ? <>
            {DEVELOPER_PAGE_KEYS.filter((page) => page !== "settings").map(developerLink)}
            {/* The Developer has no notifications feed, so its bell is a link to its own page about the system (2026-12-28) and there is no header chat icon: this link opens the chat with the Admin. */}
            <Link className={onDeveloperMessages ? "active" : ""} href={getAdminPagePath(locale, "communications")} aria-current={onDeveloperMessages ? "page" : undefined} onClick={() => setMobileOpen(false)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><AdminNavigationIcon page="communications" /></svg>
              {messages.navigation.adminPages.communications}
            </Link>
            <Link className={onSupportPage ? "active" : ""} href={getSupportPath(locale, user.role)} aria-current={onSupportPage ? "page" : undefined} onClick={() => setMobileOpen(false)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><AdminNavigationIcon page="support" /></svg>
              {messages.navigation.adminPages.support}{supportBadge}
            </Link>
            {termsLink}
            {developerLink("settings")}
          </> : user.role === "admin" ? <>{ADMIN_PAGE_KEYS.map((page) => (
            <Link
            className={!activeProfile && activeAdminPage === page ? "active" : ""}
              href={getAdminPagePath(locale, page)}
            aria-current={!activeProfile && activeAdminPage === page ? "page" : undefined}
              key={page}
              onClick={() => setMobileOpen(false)}
            >
              <svg viewBox="0 0 24 24" aria-hidden="true"><AdminNavigationIcon page={page} /></svg>
              {messages.navigation.adminPages[page]}
              {adminNavCount(page)}
            </Link>
          ))}
            {termsLink}
            {/* The system settings (moved here from the profile menu, user request 2026-12-23). */}
            <Link className={activeSettings ? "active" : ""} href={getLocalizedPath(locale, "account-settings")} aria-current={activeSettings ? "page" : undefined} onClick={() => setMobileOpen(false)}>
              <svg viewBox="0 0 24 24" aria-hidden="true"><SettingsIcon /></svg>
              {messages.onboarding.settingsTitle}
            </Link>
          </> : user.role === "followup" ? (["dashboard", ...FOLLOWUP_PAGE_KEYS] as const).map((page) => {
            const isActive = activeFollowupPage === page;
            const href = getFollowupPagePath(locale, page);
            return (
              <Link className={isActive ? "active" : ""} href={href} aria-current={isActive ? "page" : undefined} key={page} onClick={() => setMobileOpen(false)}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><FollowupNavigationIcon page={page} /></svg>
                {page === "dashboard" ? messages.navigation.adminPages.dashboard : messages.navigation.followupPages[page]}
                {followupNavCount(page)}
              </Link>
            );
          }) : user.role === "applications" ? (["dashboard", ...APPLICATIONS_PAGE_KEYS] as const).map((page) => {
            const isActive = !activeProfile && activeApplicationsPage === page;
            return (
              <Link className={isActive ? "active" : ""} href={getApplicationsPagePath(locale, page)} aria-current={isActive ? "page" : undefined} key={page} onClick={() => setMobileOpen(false)}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><ApplicationsNavigationIcon page={page} /></svg>
                {page === "dashboard" ? messages.navigation.adminPages.dashboard : messages.navigation.applicationsPages[page]}
                {applicationsNavCount(page)}
              </Link>
            );
          }) : user.role === "supervisor" ? (["dashboard", ...SUPERVISOR_PAGE_KEYS] as const).map((page) => {
            const isActive = activeSupervisorPage === page;
            const href = getSupervisorPagePath(locale, page);
            return (
              <Link className={!activeProfile && isActive ? "active" : ""} href={href} aria-current={!activeProfile && isActive ? "page" : undefined} key={page} onClick={() => setMobileOpen(false)}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><SupervisorNavigationIcon page={page} /></svg>
                {messages.navigation.supervisorPages[page]}
                {supervisorNavCount(page)}
              </Link>
            );
          }) : fieldRole ? fieldNavigation(fieldRole, fieldRole).map((page) => {
            const isActive = !activeProfile && activeFieldPage === page;
            const href = page === "dashboard" ? getRoleHomePath(locale, fieldRole) : page === "support" ? getSupportPath(locale, fieldRole) : `/${page === "vehicle" ? "vehicle" : page}`;
            return (
              <Link className={isActive ? "active" : ""} href={href} aria-current={isActive ? "page" : undefined} key={page} onClick={() => setMobileOpen(false)}>
                <svg viewBox="0 0 24 24" aria-hidden="true"><FieldNavigationIcon page={page} /></svg>
                {fieldPageTitle(messages, page, fieldRole)}
                {fieldNavCount(page)}
              </Link>
            );
          }) : null}
        </nav>

        <ProfileMenu
          locale={locale}
          messages={messages}
          user={user}
          active={activeProfile}
          name={profileName}
          detail={profileDetail}
          onNavigate={() => setMobileOpen(false)}
        />
      </aside>

      <button
        className="sidebar-toggle"
        type="button"
        aria-controls="app-sidebar"
        aria-expanded={isExpanded}
        aria-label={isExpanded ? messages.navigation.hideSidebar : messages.navigation.showSidebar}
        onClick={toggleSidebar}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="m9 6 6 6-6 6" />
        </svg>
      </button>

      <div className="workspace" inert={drawerOpen}>
        {user.viewedBy ? (
          <div className="view-as-banner" role="status">
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" /></svg>
            <p>
              <strong>{messages.viewAs.banner.replace("{name}", user.name ?? "—").replace("{role}", user.role ? messages.navigation.roles[user.role] : "")}</strong>
              <span>{messages.viewAs.bannerHint}</span>
            </p>
            {/* A plain link (never prefetched) that, with JavaScript, ends the view and closes this tab: the viewer's own tab is still open. */}
            <a
              className="btn primary sm"
              href={VIEW_AS_EXIT_PATH}
              onClick={(event) => {
                event.preventDefault();
                void fetch(`${VIEW_AS_EXIT_PATH}?return=none`, { cache: "no-store" }).finally(() => {
                  window.close();
                  // A tab the browser will not close (opened by hand) shows the viewer's own dashboard instead:
                  // a full load, so no page cached for the viewed account survives in this tab.
                  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
                  window.location.assign("/");
                });
              }}
            >
              {messages.viewAs.exit}
            </a>
          </div>
        ) : null}
        {maintenance && !user.viewedBy ? (
          <div className="view-as-banner is-warning" role="status">
            <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3M12 15v2" /></svg>
            <p><strong>{messages.navigation.maintenance.title}</strong><span>{messages.navigation.maintenance.note}</span></p>
            {user.role === "developer" && activeDeveloperPage !== "settings" ? <Link className="btn primary sm" href="/settings">{messages.navigation.maintenance.open}</Link> : null}
          </div>
        ) : null}
        <main>
          <OfflineBar />
          {/* The Developer only looks at the field dashboards (R2, 2026-12-22): the server refuses its field writes, and the pages hide them. */}
          <ViewOnlyProvider value={Boolean(user.viewedBy) || (user.role === "developer" && (currentRole === "supervisor" || currentRole === "worker" || currentRole === "driver" || currentRole === "carwash"))}>
          {/* Field tracking (location and camera) runs on every page of a role that reports its location: Maintenance Supervisor, Worker (2026-12-09), and Driver (2026-12-10). Not for the Developer (its field writes are refused since 2026-12-22), and never while viewing another account ("view as"): the viewer's own device must not report for them. */}
          {!user.viewedBy && mayWrite(user.role, "tracking:report")
            ? <FieldAccessProvider messages={messages} userId={user.id}>{children}</FieldAccessProvider>
            : children}
          </ViewOnlyProvider>
        </main>
      </div>
      {feedEnabled && !user.viewedBy ? <NotificationPopups arrival={arrival} alarm={pulse?.alarm ?? null} userId={user.id} locale={locale} messages={messages} linkSection={feedLinkSection(currentRole)} /> : null}
      </GlobalSearchProvider>
      </HeaderBellCount.Provider>
      </HeaderInboxProvider>
    </div>
  );
}

/** The pages feed items open for the role being shown. */
function feedLinkSection(role: string): FeedLinkSection {
  if (role === "followup" || role === "supervisor" || role === "applications") return role;
  if (role === "worker" || role === "driver" || role === "carwash") return "field";
  return "admin";
}
