import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { purgeExpiredImages, type RetentionClient } from "@/features/retention/images";

/**
 * Daily image retention run (vercel.json cron). Deletes uploaded image files
 * older than the retention period (90 days) and records the run for the
 * Developer dashboard. Only a caller holding CRON_SECRET may run it (Vercel
 * Cron sends `Authorization: Bearer <CRON_SECRET>`); without the secret the
 * job is disabled.
 */

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const noStore = { "Cache-Control": "private, no-store" };
/** Leave time to record the run before the platform's limit. */
const WORK_BUDGET_MS = 45_000;

function authorized(header: string | null, secret: string): boolean {
  const digest = (value: string) => createHash("sha256").update(value).digest();
  return timingSafeEqual(digest(header ?? ""), digest(`Bearer ${secret}`));
}

export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return NextResponse.json({ error: "disabled" }, { status: 503, headers: noStore });
  if (!authorized(request.headers.get("authorization"), secret)) return NextResponse.json({ error: "forbidden" }, { status: 401, headers: noStore });

  const startedAt = new Date();
  const client = createSupabaseAdminClient();
  const record = (status: "succeeded" | "failed", details: Record<string, unknown>, error: string | null) =>
    client.rpc("record_image_retention_run", { p_status: status, p_started_at: startedAt.toISOString(), p_details: details, p_error: error });

  try {
    const setting = await client.from("retention_settings").select("days").eq("key", "uploaded_images").maybeSingle();
    const days = (setting.data as { days?: number } | null)?.days ?? null;
    const result = await purgeExpiredImages(client as unknown as RetentionClient, { deadline: startedAt.getTime() + WORK_BUDGET_MS });
    const details = { days, ...result, duration_ms: Date.now() - startedAt.getTime() };
    const logged = await record("succeeded", details, null);
    if (logged.error) console.error(JSON.stringify({ level: "error", source: "retention:images", message: "run not recorded", code: logged.error.code }));
    return NextResponse.json(details, { headers: noStore });
  } catch (error) {
    const message = error instanceof Error ? error.message.slice(0, 300) : "unknown";
    console.error(JSON.stringify({ level: "error", source: "retention:images", message }));
    await record("failed", { duration_ms: Date.now() - startedAt.getTime() }, message);
    return NextResponse.json({ error: "failed" }, { status: 500, headers: noStore });
  }
}
