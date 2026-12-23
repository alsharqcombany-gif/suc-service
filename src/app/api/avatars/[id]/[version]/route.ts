import { getSignedInUser } from "@/features/auth/session";
import { readAvatar } from "@/features/avatars/server";

const empty = (status: number) => new Response(null, { status, headers: { "Cache-Control": "private, no-store" } });

/**
 * A person's profile picture, for any signed-in account with a role. Only pages
 * that show the person give out the address (its version is a random id). A
 * version never changes, so the browser keeps it.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string; version: string }> }) {
  const user = await getSignedInUser().catch(() => undefined);
  if (user === undefined) return empty(503);
  if (!user) return empty(401);
  if (!user.role) return empty(403);
  const { id, version } = await params;
  const picture = await readAvatar(id, version);
  if (!picture) return empty(404);
  return new Response(picture, { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=31536000, immutable" } });
}
