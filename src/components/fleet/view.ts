import type { Locale } from "@/i18n/config";

/**
 * Who is looking at the fleet modules. The Maintenance Supervisor edits its
 * own cards and workshops; Follow-up monitors every branch read-only (user
 * decision 2026-12-07) and sees money only with `reports:financial`. The UI
 * hides what a view cannot do; the server enforces it regardless.
 */
export type FleetView = Readonly<{ section: "supervisor" | "followup" | "admin"; readOnly: boolean; showMoney: boolean }>;

export const SUPERVISOR_VIEW: FleetView = { section: "supervisor", readOnly: false, showMoney: true };

export function fleetPaths(locale: Locale, view: FleetView): Readonly<{
  cards: string;
  card: (id: string) => string;
  workshops: string;
  workshop: (id: string) => string;
  vehicle: ((id: string, branchId: string | null) => string) | null;
}> {
  // The Admin opens a card read-only from its notifications and dashboard (2026-12-17); its vehicle opens on the branch page.
  if (view.section === "admin") {
    return {
      cards: `/`,
      card: (id: string) => `/cards/${encodeURIComponent(id)}`,
      workshops: `/branches`,
      // No workshop page of the Admin's own: the branch directory.
      workshop: () => `/branches`,
      vehicle: (id: string, branchId: string | null) => (branchId ? `/branches/${encodeURIComponent(branchId)}/vehicles/${encodeURIComponent(id)}` : `/branches`),
    };
  }
  if (view.section === "followup") {
    return {
      cards: `/vehicles?view=cards`,
      card: (id: string) => `/cards/${encodeURIComponent(id)}`,
      workshops: `/maintenance-centers`,
      workshop: (id: string) => `/maintenance-centers/${encodeURIComponent(id)}`,
      vehicle: (id: string) => `/vehicles/${encodeURIComponent(id)}`,
    };
  }
  return {
    cards: `/maintenance-cards`,
    card: (id: string) => `/maintenance-cards/${encodeURIComponent(id)}`,
    workshops: `/workshops`,
    workshop: (id: string) => `/workshops/${encodeURIComponent(id)}`,
    vehicle: null,
  };
}
