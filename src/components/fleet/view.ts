import type { Locale } from "@/i18n/config";

/**
 * Who is looking at the fleet modules. The Maintenance Supervisor edits its
 * own cards and workshops; Follow-up monitors every branch read-only (user
 * decision 2026-12-07) and sees money only with `reports:financial`. The UI
 * hides what a view cannot do; the server enforces it regardless.
 */
export type FleetView = Readonly<{ section: "supervisor" | "followup"; readOnly: boolean; showMoney: boolean }>;

export const SUPERVISOR_VIEW: FleetView = { section: "supervisor", readOnly: false, showMoney: true };

export function fleetPaths(locale: Locale, view: FleetView) {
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
