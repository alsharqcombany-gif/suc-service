import { parseOdometer } from "../trips/model";

/**
 * Periodic service by the odometer (pure, no I/O; user request 2026-12-29). A vehicle is due `intervalKm` after its last
 * periodic service; its Maintenance Supervisor is told `leadKm` before and again when it is due (the database's
 * `vehicle_service_monitor_run`, migration 20261229150000). Closing a periodic maintenance card starts the count again.
 */

export type ServiceSettings = Readonly<{ intervalKm: number; leadKm: number }>;
export const SERVICE_INTERVAL_MIN = 500;
export const SERVICE_INTERVAL_MAX = 100_000;

/** Where a vehicle stands. `unset`: its last service is not known; `unread`: no odometer reading was recorded yet. */
export type ServiceState = "due" | "soon" | "unset" | "unread" | "ok";

export type ServiceRecord = Readonly<{ vehicleId: string; plate: string; lastKm: number | null; currentKm: number | null }>;
/** `leftKm`: until the next service, negative once past it; null when it cannot be known. */
export type VehicleService = ServiceRecord & Readonly<{ state: ServiceState; leftKm: number | null }>;

export function serviceOf(record: ServiceRecord, settings: ServiceSettings): VehicleService {
  if (record.lastKm === null) return { ...record, state: "unset", leftKm: null };
  if (record.currentKm === null) return { ...record, state: "unread", leftKm: null };
  const leftKm = record.lastKm + settings.intervalKm - record.currentKm;
  return { ...record, state: leftKm <= 0 ? "due" : leftKm <= settings.leadKm ? "soon" : "ok", leftKm };
}

const ORDER: Readonly<Record<ServiceState, number>> = { due: 0, soon: 1, unset: 2, ok: 3, unread: 4 };

/** What needs the Supervisor first: due, near, then the vehicles whose last service nobody entered. */
export function sortServices(services: readonly VehicleService[]): VehicleService[] {
  return [...services].sort((a, b) => ORDER[a.state] - ORDER[b.state] || (a.leftKm ?? 0) - (b.leftKm ?? 0) || a.plate.localeCompare(b.plate));
}

export type ServiceError = "invalidKm" | "aboveCurrent" | "invalidInterval" | "invalidLead" | "notFound" | "forbidden" | "failed";

/** The odometer at the last service, typed by the Supervisor: never above the vehicle's latest reading. */
export function parseLastService(value: unknown, currentKm: number | null): { ok: true; value: number } | { ok: false; error: ServiceError } {
  const km = parseOdometer(value);
  if (km === null || km === undefined) return { ok: false, error: "invalidKm" };
  return currentKm !== null && km > currentKm ? { ok: false, error: "aboveCurrent" } : { ok: true, value: km };
}

export function parseServiceSettings(interval: unknown, lead: unknown): { ok: true; value: ServiceSettings } | { ok: false; error: ServiceError } {
  const intervalKm = parseOdometer(interval);
  if (intervalKm === null || intervalKm === undefined || intervalKm < SERVICE_INTERVAL_MIN || intervalKm > SERVICE_INTERVAL_MAX) return { ok: false, error: "invalidInterval" };
  const leadKm = parseOdometer(lead);
  if (leadKm === null || leadKm === undefined || leadKm >= intervalKm) return { ok: false, error: "invalidLead" };
  return { ok: true, value: { intervalKm, leadKm } };
}

/** A stored reminder ('service:soon', 'service:due', with the plate and the kilometres), or null when it is something else. */
export function serviceNotice(title: string, body: string | null): Readonly<{ kind: "soon" | "due"; plate: string; km: number }> | null {
  if (title !== "service:soon" && title !== "service:due") return null;
  let stored: { plate?: unknown; km?: unknown } = {};
  try { stored = (body ? JSON.parse(body) : {}) as typeof stored; } catch { /* the words without the numbers */ }
  return { kind: title === "service:due" ? "due" : "soon", plate: typeof stored.plate === "string" ? stored.plate : "—", km: typeof stored.km === "number" ? stored.km : 0 };
}
