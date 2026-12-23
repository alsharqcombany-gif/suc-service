/**
 * Driver directory and profiles for the Applications Department (قسم التطبيقات, user request
 * 2026-12-22). Pure: no I/O. The server module reads Driver accounts and their trips (only trips
 * whose `traveler_role` is `driver`) and summarizes them here.
 */

export type DriverTrip = Readonly<{
  id: string;
  driverId: string;
  number: number | null;
  vehicle: string | null;
  branch: string | null;
  origin: string | null;
  destination: string | null;
  purpose: string | null;
  startedAt: string | null;
  endedAt: string | null;
  startKm: number | null;
  endKm: number | null;
  /** How a trip was ended by someone else (`monitoring`: closed by the department; `auto`: by the database); null otherwise. */
  closeReason: string | null;
}>;

export type DriverAccount = Readonly<{ id: string; name: string; branch: string | null; phone: string | null; suspended: boolean }>;

/** `onTrip`: a trip under way; `available`: none; `suspended`: the account is blocked from signing in. */
export type DriverStatus = "onTrip" | "available" | "suspended";

/** Badge tone per status. Lives here, not in the client directory, so server pages get the real map. */
export const DRIVER_STATUS_TONE: Readonly<Record<DriverStatus, string>> = { onTrip: "tone-info", available: "tone-success", suspended: "tone-neutral" };

export type DriverSummary = DriverAccount & Readonly<{
  status: DriverStatus;
  currentTrip: DriverTrip | null;
  /** Trips started today (Asia/Riyadh), finished or not. */
  tripsToday: number;
  /** Trips that ended today. */
  completedToday: number;
  /** Kilometres of trips that ended today, from odometer readings. */
  kmToday: number;
  /** Start of the latest trip, any day; null when none is known. */
  lastTripAt: string | null;
}>;

export type DriverTotals = Readonly<{ drivers: number; onTrip: number; available: number; tripsToday: number; completedToday: number; kmToday: number }>;

/** Distance of one trip from its odometer readings, or null when one is missing. */
export function tripKm(trip: Pick<DriverTrip, "startKm" | "endKm">): number | null {
  return trip.startKm !== null && trip.endKm !== null && trip.endKm >= trip.startKm ? trip.endKm - trip.startKm : null;
}

const time = (value: string | null): number => (value ? Date.parse(value) : Number.NaN);

/** Each Driver with their status and today's figures; on a trip first, then by name. */
export function summarizeDrivers(accounts: readonly DriverAccount[], trips: readonly DriverTrip[], todayStart: string, locale = "ar"): DriverSummary[] {
  const start = Date.parse(todayStart);
  const byDriver = new Map<string, DriverTrip[]>();
  for (const trip of trips) byDriver.set(trip.driverId, [...(byDriver.get(trip.driverId) ?? []), trip]);
  return accounts.map((account): DriverSummary => {
    const own = byDriver.get(account.id) ?? [];
    const current = own.filter((trip) => trip.startedAt !== null && trip.endedAt === null)
      .sort((a, b) => time(b.startedAt) - time(a.startedAt))[0] ?? null;
    const endedToday = own.filter((trip) => trip.endedAt !== null && time(trip.endedAt) >= start);
    const latest = own.reduce<number>((max, trip) => (Number.isFinite(time(trip.startedAt)) ? Math.max(max, time(trip.startedAt)) : max), Number.NEGATIVE_INFINITY);
    return {
      ...account,
      status: account.suspended ? "suspended" : current ? "onTrip" : "available",
      currentTrip: current,
      tripsToday: own.filter((trip) => time(trip.startedAt) >= start).length,
      completedToday: endedToday.length,
      kmToday: endedToday.reduce((sum, trip) => sum + (tripKm(trip) ?? 0), 0),
      lastTripAt: Number.isFinite(latest) ? new Date(latest).toISOString() : null,
    };
  }).sort((a, b) => Number(b.status === "onTrip") - Number(a.status === "onTrip") || a.name.localeCompare(b.name, locale));
}

export function driverTotals(drivers: readonly DriverSummary[]): DriverTotals {
  return {
    drivers: drivers.length,
    onTrip: drivers.filter((driver) => driver.status === "onTrip").length,
    available: drivers.filter((driver) => driver.status === "available").length,
    tripsToday: drivers.reduce((sum, driver) => sum + driver.tripsToday, 0),
    completedToday: drivers.reduce((sum, driver) => sum + driver.completedToday, 0),
    kmToday: drivers.reduce((sum, driver) => sum + driver.kmToday, 0),
  };
}

/** The most recent trip events (a start, or an end), newest first: the department's activity feed. */
export type DriverActivity = Readonly<{ key: string; kind: "started" | "ended"; at: string; trip: DriverTrip }>;

export function driverActivity(trips: readonly DriverTrip[], limit: number): DriverActivity[] {
  const events: DriverActivity[] = [];
  for (const trip of trips) {
    if (trip.startedAt) events.push({ key: `${trip.id}:s`, kind: "started", at: trip.startedAt, trip });
    if (trip.endedAt) events.push({ key: `${trip.id}:e`, kind: "ended", at: trip.endedAt, trip });
  }
  return events.sort((a, b) => time(b.at) - time(a.at) || a.key.localeCompare(b.key)).slice(0, limit);
}

/** Digits of a phone number without the leading zeros, so 050… finds +96650…; Arabic-Indic digits count. */
function phoneDigits(value: string): string {
  return value.replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660)).replace(/\D/g, "").replace(/^0+/, "");
}

/** Matches a directory search (name, branch, phone) and status filter. */
export function filterDrivers(drivers: readonly DriverSummary[], query: string, status: DriverStatus | ""): DriverSummary[] {
  const needle = query.trim().toLowerCase();
  // Only a query that looks like a phone number is compared by its digits.
  const digits = /^[+\d٠-٩ ()-]+$/.test(needle) ? phoneDigits(needle) : "";
  return drivers.filter((driver) => (!status || driver.status === status)
    && (!needle || [driver.name, driver.branch, driver.phone].some((value) => value?.toLowerCase().includes(needle))
      || (digits !== "" && driver.phone !== null && phoneDigits(driver.phone).includes(digits))));
}
