import Link from "next/link";
import type { ReactNode } from "react";
import type { Messages } from "@/i18n/types";
import { HeaderLocaleSwitcher } from "@/components/i18n/header-locale-switcher";

type DashboardHeaderProps = Readonly<{
  title: string;
  description: string;
  messages: Messages;
  showControls?: boolean;
  showHeaderImage?: boolean;
  /** Short header without the image height; defaults to on when controls are hidden. */
  compact?: boolean;
  notificationsHref?: string;
  notificationCount?: number;
  action?: ReactNode;
  /** Live filter controls replacing the static ones (Follow-up dashboard). */
  filters?: ReactNode;
  /** Live search and utility icons replacing the static ones (Follow-up dashboard). */
  search?: ReactNode;
}>;

export function DashboardHeader({ title, description, messages, showControls = true, showHeaderImage = true, compact = !showControls, notificationsHref, notificationCount, action, filters, search }: DashboardHeaderProps) {
  const controls = messages.headerControls;
  const headerClassName = [
    "intro",
    !showHeaderImage && "intro--no-image",
    compact && "intro--compact",
    action && "intro--has-action",
  ].filter(Boolean).join(" ");

  return (
    <section className={headerClassName} aria-labelledby="page-title">
      <div className="intro-content">
        <div>
          {action ? (
            <div className="intro-heading-row">
              <h1 id="page-title">{title}</h1>
              <div className="intro-actions">{action}</div>
            </div>
          ) : <h1 id="page-title">{title}</h1>}
          <p>{description}</p>
        </div>
        {showControls && filters ? filters : null}
        {showControls && !filters && <div className="intro-filter-controls">
          <label className="intro-filter-select">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M3 21h18M5 21V7l7-4 7 4v14M9 10h1M14 10h1M9 14h1M14 14h1M10 21v-4h4v4" />
            </svg>
            <select aria-label={controls.branch} defaultValue="all">
              <option value="all">{controls.allBranches}</option>
              <option value="riyadh">{controls.riyadh}</option>
              <option value="jeddah">{controls.jeddah}</option>
              <option value="dammam">{controls.dammam}</option>
              <option value="makkah">{controls.makkah}</option>
            </select>
          </label>
          <label className="intro-filter-select">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="3" y="5" width="18" height="16" rx="2" />
              <path d="M16 3v4M8 3v4M3 10h18" />
            </svg>
            <select aria-label={controls.timeRange} defaultValue="30">
              <option value="30">{controls.last30Days}</option>
              <option value="7">{controls.last7Days}</option>
              <option value="90">{controls.last90Days}</option>
            </select>
          </label>
          <span className="intro-last-updated">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M20 7v5h-5M4 17v-5h5" />
              <path d="M5.6 9a7 7 0 0 1 11.6-2L20 12M4 12l2.8 5a7 7 0 0 0 11.6-2" />
            </svg>
            {controls.updatedRecently}
          </span>
        </div>}
      </div>

      {showControls && search ? search : null}
      {showControls && !search && <div className="intro-search">
        <div className="global-search-wrap">
          <label className="intro-search-box">
            <span className="sr-only">{controls.searchLabel}</span>
            <input type="search" autoComplete="off" placeholder={controls.searchPlaceholder} />
            <button type="button" aria-label={controls.searchButton} title={controls.searchButton}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <circle cx="11" cy="11" r="7" />
                <path d="m16 16 4 4" />
              </svg>
            </button>
          </label>
        </div>
        <div className="intro-icon-group">
          <button type="button" className="intro-utility-button" aria-label={controls.calendar} title={controls.calendar}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <rect x="3" y="5" width="18" height="16" rx="2" />
              <path d="M16 3v4M8 3v4M3 10h18M8 14h3M8 17h6" />
            </svg>
          </button>
          {notificationsHref ? (
            <Link className="intro-notification" href={notificationsHref} aria-label={controls.notifications} title={controls.notifications}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
                <path d="M10 21h4" />
              </svg>
              {notificationCount ? <i aria-hidden="true">{notificationCount}</i> : null}
            </Link>
          ) : <button type="button" className="intro-notification" aria-label={`${controls.notifications}, ${controls.unreadNotifications}`} title={controls.notifications}>
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
              <path d="M10 21h4" />
            </svg>
            <i aria-hidden="true">8</i>
          </button>}
          <HeaderLocaleSwitcher label={messages.common.languageLabel} />
        </div>
      </div>}
    </section>
  );
}
