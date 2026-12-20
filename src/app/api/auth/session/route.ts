import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";

/**
 * Returns the signed-in user's identity, role, and permissions.
 * 401 when signed out; 403 when the account has no approved role.
 * Permissions are informational for the UI; the server re-checks every action.
 */
export async function GET() {
  const result = await authorizeRequest(undefined, { readOnly: true, duringTask: true });
  if (!result.ok) return result.response;

  const { id, email, role, permissions } = result.user;
  return NextResponse.json({ user: { id, email, role, permissions } }, { headers: { "Cache-Control": "private, no-store" } });
}
