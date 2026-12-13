import "server-only";
import { hasPermission } from "@/features/auth/permissions";
import { authorize } from "@/features/auth/session";
import { delayAudienceLevel } from "@/features/delays/model";
import { listOpenDelays, reportDelayError } from "@/features/delays/server";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { RoadIncidents } from "./road-incidents";

/** Open road incidents for this reader, with the time they were read; null when they could not be read (logged). */
async function loadIncidents(readerId: string, minLevel: 2 | 3 | null) {
  try {
    const delays = await listOpenDelays(minLevel ? { kind: "road", minLevel, orResponsible: readerId } : { kind: "road", responsibleId: readerId });
    return { delays, now: Date.now() };
  } catch (error) {
    reportDelayError("road-section", error);
    return null;
  }
}

/**
 * Open road incidents the signed-in reader hears about: Follow-up and the
 * Admin by role (from level 2 / 3), and anyone their own trips' incidents.
 * Renders nothing when there are none (or they could not be read: logged).
 */
export async function RoadIncidentsSection({ locale, messages }: Readonly<{ locale: Locale; messages: Messages }>) {
  const auth = await authorize();
  if (!auth.ok) return null;
  const minLevel = delayAudienceLevel(auth.user.role);
  const loaded = await loadIncidents(auth.user.id, minLevel);
  if (!loaded || loaded.delays.length === 0) return null;
  return (
    <RoadIncidents
      locale={locale}
      messages={messages}
      delays={loaded.delays}
      viewerId={auth.user.id}
      canReview={minLevel !== null && hasPermission(auth.user.role, "notifications:operational")}
      now={loaded.now}
    />
  );
}
