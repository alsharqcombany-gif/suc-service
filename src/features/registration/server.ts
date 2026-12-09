import "server-only";
import { headers } from "next/headers";
import { getAuditLogger, getAuditRequestContext } from "@/features/audit/server";
import { authorize } from "@/features/auth/session";
import bcrypt from "bcryptjs";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createRegistrationService, type PendingRegistration, type RegistrationService } from "./service";
import { createSupabaseAccountGateway, createSupabaseRegistrationRepository, isMissingSchemaError } from "./supabase";

let missingSchemaReported = false;

/** Structured, payload-free error line (no names, emails, phones, or tokens). */
function reportError(source: string, error: unknown) {
  if (isMissingSchemaError(error)) {
    // A setup step, not a runtime fault: say what to do, once per server process.
    if (!missingSchemaReported) {
      missingSchemaReported = true;
      console.warn(
        "[registration] The registration schema is missing or outdated. Apply the migrations in supabase/migrations/ in order " +
          "(Supabase SQL editor or `supabase db push`). Registration and review stay unavailable until then.",
      );
    }
    return;
  }
  console.error(
    JSON.stringify({
      level: "error",
      source: `registration:${source}`,
      errorName: error instanceof Error ? error.name : "unknown",
      message: error instanceof Error ? error.message.slice(0, 200) : undefined,
    }),
  );
}

async function auditSink(event: Parameters<ReturnType<typeof getAuditLogger>["record"]>[0]) {
  const request = getAuditRequestContext(await headers());
  const result = await getAuditLogger().record({ ...event, request });
  if (result.status === "failed") throw result.error;
}

const BCRYPT_COST = 12;

function getRegistrationService(): RegistrationService {
  const client = createSupabaseAdminClient();
  return createRegistrationService({
    repository: createSupabaseRegistrationRepository(client),
    accounts: createSupabaseAccountGateway(client),
    // Cost 12: about a quarter second per hash; only the hash is ever stored.
    hashPassword: (password) => bcrypt.hash(password, BCRYPT_COST),
    audit: auditSink,
    onError: reportError,
  });
}

export { getRegistrationService, reportError as reportRegistrationError };

export async function clientIp(): Promise<string | null> {
  return getAuditRequestContext(await headers()).ipAddress ?? null;
}

export type RegistrationQueueResult = { ok: true; requests: PendingRegistration[] } | { ok: false; reason: "forbidden" | "notConfigured" | "unavailable" };

/** The Admin queue. Authorizes `accounts:review` itself, whatever the calling page checked. */
export async function listRegistrationRequests(): Promise<RegistrationQueueResult> {
  const auth = await authorize("accounts:review");
  if (!auth.ok) return { ok: false, reason: "forbidden" };
  try {
    return { ok: true, requests: await getRegistrationService().listPending() };
  } catch (error) {
    reportError("list", error);
    return { ok: false, reason: isMissingSchemaError(error) ? "notConfigured" : "unavailable" };
  }
}
