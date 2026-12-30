import { ClockIcon, WarningIcon, WrenchIcon } from "@/components/fleet/modal-icons";
import { TabbedCard } from "@/components/layout/tabs";
import { FaultCategoriesSection } from "@/components/maintenance/fault-category-cards";
import { ServiceDistancesSection } from "@/components/maintenance/service-distances";
import { FaultReportCategoriesSection } from "@/components/maintenance/fault-report-category-cards";
import type { FaultReportCategory } from "@/features/faults/model";
import type { ServiceSettings } from "@/features/vehicle-service/model";
import type { FaultCategory } from "@/features/maintenance/fault-types";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";

/**
 * Admin Settings → "Fault management" (user request 2026-12-23): one card with three tabs: the maintenance-card
 * fault categories, the categories Workers pick under "Fault detected", and the periodic service distances (2026-12-29). null: could not be loaded.
 */
export function FaultManagementAdmin({ locale, messages, categories, reportCategories, service }: Readonly<{
  locale: Locale;
  messages: Messages;
  categories: FaultCategory[] | null;
  reportCategories: FaultReportCategory[] | null;
  /** Periodic service by the odometer (2026-12-29). */
  service: ServiceSettings | null;
}>) {
  const copy = messages.faults.manage;
  return (
    <TabbedCard
      id="fault-management-admin"
      kind="content"
      layout="bar"
      className="task-evaluation-admin"
      titleId="fault-management-admin-title"
      aria-labelledby="fault-management-admin-title"
      lead={<span className="icon-tile lg" aria-hidden="true"><WrenchIcon /></span>}
      title={copy.title}
      description={copy.description}
      tabsLabel={copy.tabsLabel}
      tabs={[
        { key: "categories", label: messages.fleet.faultCategories.title, icon: <WrenchIcon />, content: <FaultCategoriesSection locale={locale} messages={messages} categories={categories} /> },
        { key: "reports", label: messages.faults.admin.title, icon: <WarningIcon />, content: <FaultReportCategoriesSection locale={locale} messages={messages} categories={reportCategories} /> },
        { key: "service", label: messages.vehicleService.title, icon: <ClockIcon />, content: <ServiceDistancesSection messages={messages} settings={service} /> },
      ]}
    />
  );
}
