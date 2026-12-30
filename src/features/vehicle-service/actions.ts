"use server";

import { revalidatePath } from "next/cache";
import { authorize } from "@/features/auth/session";
import { isUuid } from "@/features/maintenance/model";
import { listCardVehicles } from "@/features/maintenance/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { parseServiceSettings, type ServiceError } from "./model";
import { reportServiceError, saveServiceSettings, setLastService } from "./server";

export type ServiceResult = Readonly<{ ok: true } | { ok: false; error: ServiceError }>;

/** The Maintenance Supervisor enters a vehicle's odometer at its last periodic service: a vehicle they may open a card for. */
export async function saveLastService(vehicleId: unknown, km: unknown): Promise<ServiceResult> {
  const auth = await authorize("maintenance:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  if (!isUuid(vehicleId)) return { ok: false, error: "notFound" };
  try {
    const vehicles = await listCardVehicles(createSupabaseAdminClient(), { id: auth.user.id, unrestricted: auth.user.role === "developer" });
    if (!vehicles.some((vehicle) => vehicle.id === vehicleId.toLowerCase())) return { ok: false, error: "notFound" };
    return await setLastService(auth.user.id, vehicleId.toLowerCase(), km);
  } catch (error) {
    reportServiceError("set", error);
    return { ok: false, error: "failed" };
  }
}

/** The Admin's two distances, for every vehicle. */
export async function saveServiceDistances(interval: unknown, lead: unknown): Promise<ServiceResult> {
  const auth = await authorize("fault-types:manage");
  if (!auth.ok) return { ok: false, error: "forbidden" };
  const settings = parseServiceSettings(interval, lead);
  if (!settings.ok) return settings;
  try {
    await saveServiceSettings(auth.user.id, settings.value);
  } catch (error) {
    reportServiceError("settings", error);
    return { ok: false, error: "failed" };
  }
  revalidatePath("/[locale]/account/settings", "page");
  return { ok: true };
}
