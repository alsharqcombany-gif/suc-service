import { notFound } from "next/navigation";
import { RoleDashboardView } from "@/components/dashboard/role-dashboard-view";
import { isLocale } from "@/i18n/config";
import { isDashboardKey } from "@/lib/roles";

/**
 * A business dashboard opened by the Developer at `/dashboards/{role}` (the
 * proxy sends everyone else to `/`). Each role's canonical dashboard is `/`.
 * The page's own server check still enforces the dashboard permission.
 */
export default async function RoleDashboardPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; role: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { locale, role } = await params;
  if (!isLocale(locale) || !isDashboardKey(role)) notFound();
  return <RoleDashboardView locale={locale} role={role} query={await searchParams} returnTo={`/dashboards/${role}`} />;
}
