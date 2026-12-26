import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { loadAccounts, type DirectoryAccount } from "@/features/auth/account-directory";
import { accountLabel } from "@/features/auth/display-name";
import { resolveRoleFromAppMetadata } from "@/features/auth/permissions";
import { isInternalEmail } from "@/features/registration/model";
import { todayWindow } from "@/features/tracking/model";
import { formatPhone } from "@/lib/phone";
import { readAll } from "@/lib/supabase/read-all";
import { driverActivity, driverTotals, summarizeDrivers, type DriverAccount, type DriverActivity, type DriverSummary, type DriverTotals, type DriverTrip } from "./model";

/**
 * Driver accounts and their trips, for the Applications Department (`drivers:view`, user request
 * 2026-12-22). Read only, with the service role; callers authorize first. Every trip query is
 * limited to `traveler_role = 'driver'` and every account to the Driver role, so nothing here ever
 * returns another role's person or trip.
 */

export class DriverStoreError extends Error {
  readonly code: string | undefined;
  constructor(operation: string, code: string | undefined) {
    super(`drivers ${operation} failed (${code ?? "unknown"})`);
    this.name = "DriverStoreError";
    this.code = code;
  }
}

export function reportDriverError(source: string, error: unknown) {
  console.error(JSON.stringify({
    level: "error",
    source: `drivers:${source}`,
    errorName: error instanceof Error ? error.name : "unknown",
    message: error instanceof Error ? error.message.slice(0, 200) : undefined,
  }));
}

const DAY_MS = 24 * 60 * 60_000;
/** Directory window: trips started this many days back count for "last trip". */
const DIRECTORY_DAYS = 30;
/** A profile lists this many of the Driver's latest trips. */
const PROFILE_TRIPS = 100;

const TRIP_COLUMNS = "id,driver_id,trip_number,origin,destination,purpose,started_at,ended_at,start_odometer_km,end_odometer_km,close_reason,vehicle:vehicles!vehicle_id(plate_number),branch:branches!branch_id(name)";
type TripRow = {
  id: string; driver_id: string; trip_number: number | string | null; origin: string | null; destination: string | null; purpose: string | null;
  started_at: string | null; ended_at: string | null; start_odometer_km: number | null; end_odometer_km: number | null; close_reason: string | null;
  vehicle: { plate_number: string } | null; branch: { name: string } | null;
};

function toTrip(row: TripRow): DriverTrip {
  return {
    id: row.id, driverId: row.driver_id, number: row.trip_number === null ? null : Number(row.trip_number),
    vehicle: row.vehicle?.plate_number ?? null, branch: row.branch?.name ?? null, origin: row.origin, destination: row.destination, purpose: row.purpose,
    startedAt: row.started_at, endedAt: row.ended_at, startKm: row.start_odometer_km, endKm: row.end_odometer_km, closeReason: row.close_reason,
  };
}

function toDriver(user: DirectoryAccount, phones: ReadonlyMap<string, string>, now: number): DriverAccount {
  const profile = user.user_metadata?.profile as { branch?: unknown } | undefined;
  const branch = typeof profile?.branch === "string" ? profile.branch.trim() : "";
  const phone = phones.get(user.id);
  return { id: user.id, name: accountLabel(user), branch: branch || null, phone: phone ? formatPhone(phone) : null, suspended: user.banned_until !== null && Date.parse(user.banned_until) > now };
}

async function driverAccounts(ids?: readonly string[]): Promise<DirectoryAccount[]> {
  const users = await loadAccounts(createSupabaseAdminClient(), { roles: ["driver"], ...(ids ? { ids } : {}) })
    .catch((error: { code?: string }) => { throw new DriverStoreError("accounts", error.code); });
  // The directory filters by role already; checked again so a changed role never shows here.
  return users.filter((user) => resolveRoleFromAppMetadata(user.app_metadata) === "driver");
}

/**
 * Drivers' phone numbers. The shared account directory leaves numbers out on purpose; `driver_phones` returns only
 * an id and a number, for Driver accounts only (migration 20261223230000). `driverId`: that one only.
 * Best effort: the directory and the profile still show without them.
 */
async function driverPhones(driverId?: string): Promise<Map<string, string>> {
  const client = createSupabaseAdminClient();
  const { data, error } = await readAll<{ id: string; phone: string }>((from, to) =>
    client.rpc("driver_phones", { p_ids: driverId ? [driverId] : null }).range(from, to));
  if (error) reportDriverError("phones", new DriverStoreError("phones", error.code));
  return new Map(data.map((row) => [row.id, row.phone]));
}

export type DriverDirectory = Readonly<{ drivers: DriverSummary[]; totals: DriverTotals; activity: DriverActivity[]; generatedAt: string; todayStart: string }>;

/** Every Driver (all branches) with status and today's figures, and the latest trip events. `withPhones`: only for the list that shows them. */
export async function loadDriverDirectory({ withPhones = false, activityLimit = 12, now = Date.now() }: Readonly<{ withPhones?: boolean; activityLimit?: number; now?: number }> = {}): Promise<DriverDirectory> {
  const client = createSupabaseAdminClient();
  const today = todayWindow(now);
  const since = new Date(now - DIRECTORY_DAYS * DAY_MS).toISOString();
  const [users, phones, trips] = await Promise.all([
    driverAccounts(),
    withPhones ? driverPhones() : Promise.resolve(new Map<string, string>()),
    readAll((from, to) => client.from("trips").select(TRIP_COLUMNS).eq("traveler_role", "driver")
      .or(`started_at.gte.${since},ended_at.is.null`).not("started_at", "is", null)
      .order("started_at", { ascending: false }).order("id").range(from, to), { max: 10_000 }),
  ]);
  if (trips.error) throw new DriverStoreError("trips", trips.error.code);
  const rows = (trips.data as unknown as TripRow[]).map(toTrip);
  const accounts = users.map((user) => toDriver(user, phones, now));
  const known = new Set(accounts.map((account) => account.id));
  const drivers = summarizeDrivers(accounts, rows, today.start);
  return {
    drivers,
    totals: driverTotals(drivers),
    activity: driverActivity(rows.filter((trip) => known.has(trip.driverId)), activityLimit),
    generatedAt: new Date(now).toISOString(),
    todayStart: today.start,
  };
}

export type DriverProfile = Readonly<{ driver: DriverSummary; email: string | null; trips: DriverTrip[]; limited: boolean; generatedAt: string }>;

/** One Driver's profile and latest trips; null when the account is unknown or is not a Driver. */
export async function loadDriverProfile(driverId: string, now: number = Date.now()): Promise<DriverProfile | null> {
  const [user] = await driverAccounts([driverId]);
  if (!user) return null;
  const client = createSupabaseAdminClient();
  const [phones, { data, error }] = await Promise.all([driverPhones(user.id), client.from("trips").select(TRIP_COLUMNS).eq("driver_id", driverId).eq("traveler_role", "driver")
    .not("started_at", "is", null).order("started_at", { ascending: false }).limit(PROFILE_TRIPS + 1)]);
  if (error) throw new DriverStoreError("profileTrips", error.code);
  const rows = ((data ?? []) as unknown as TripRow[]).map(toTrip);
  const trips = rows.slice(0, PROFILE_TRIPS);
  const [driver] = summarizeDrivers([toDriver(user, phones, now)], trips, todayWindow(now).start);
  // An account created with a phone only has an internal address that receives no mail: never shown.
  return { driver, email: isInternalEmail(user.email) ? null : user.email, trips, limited: rows.length > PROFILE_TRIPS, generatedAt: new Date(now).toISOString() };
}
