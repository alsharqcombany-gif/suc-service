import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { unpackOperations, type OperationCount, type OperationWindow } from "./operations";

/**
 * Every branch's work results in each window (`branch_operation_results`, migration 20261228170000),
 * in one request. The caller authorizes `reports:view` or `branches:manage`.
 */
export async function loadOperationResults(windows: readonly OperationWindow[]): Promise<OperationCount[]> {
  const iso = (at: number) => new Date(at).toISOString();
  const { data, error } = await createSupabaseAdminClient().rpc("branch_operation_results", {
    p_from: windows.map((window) => iso(window.from)), p_to: windows.map((window) => iso(window.to)),
  });
  if (error) throw new Error(`operation results failed (${error.code ?? "unknown"})`);
  return unpackOperations(data);
}
