import "server-only";
import { MovementHistoryWorkspace } from "@/components/admin/movement-history-workspace";
import { TripDetailWorkspace } from "@/components/admin/trip-detail-workspace";
import { listUserPhotos, reportPhotoError } from "@/features/photos/server";
import { loadMovementHistory, loadTripDetail, reportTrackingError, type MovementHistory } from "@/features/tracking/server";
import { isUuid } from "@/features/tracking/model";
import { hasPermission, travelerRolesFor } from "@/features/auth/permissions";
import { getCurrentRole } from "@/features/auth/session";
import type { Locale } from "@/i18n/config";
import type { Messages } from "@/i18n/types";
import { Card } from "@/components/layout/card";
import { TranslatedContent } from "@/components/i18n/translated-content";

/**
 * Trip detail and movement history bodies shared by Admin, Follow-up and the
 * Applications Department Trips (same behavior; user decision 2026-12-07). The
 * route checks the section's dashboard permission and `tracking:manage` before
 * rendering; the data is limited to the reader's travelers (`travelerRolesFor`,
 * 2026-12-22): another department's traveler is "not found".
 */

type Base = Readonly<{ locale: Locale; messages: Messages; userId: string }>;

function Missing({ title, description, failed, backHref, backLabel }: Readonly<{ title: string; description: string; failed: boolean; backHref: string; backLabel: string }>) {
  return (
    <Card as="article" span><div className="empty-state centered" role={failed ? "alert" : undefined}>
        <strong>{title}</strong>
        {failed ? null : <p>{description}</p>}
        <a className="btn secondary" href={backHref}>{backLabel}</a>
      </div></Card>
  );
}

export async function TripDetailContent({ locale, messages, userId }: Base) {
  const copy = messages.tripDetail;
  const tripsPath = "/trips";
  const role = await getCurrentRole();
  let detail = null;
  let failed = false;
  try {
    detail = await loadTripDetail(userId, travelerRolesFor(role));
  } catch (error) {
    reportTrackingError("detailPage", error);
    failed = true;
  }
  const photos = detail ? await listUserPhotos(userId).catch((error: unknown) => { reportPhotoError("detailPhotos", error); return null; }) : null;
  if (!detail) {
    return <TranslatedContent locale={locale}><Missing title={failed ? copy.loadError : copy.notFoundTitle} description={copy.notFoundDescription} failed={failed} backHref={tripsPath} backLabel={copy.back} /></TranslatedContent>;
  }
  return <TranslatedContent locale={locale}><TripDetailWorkspace locale={locale} messages={messages} userId={userId} initial={detail} photos={photos} tripsPath={tripsPath} canCloseTrip={hasPermission(role, "trips:close")} /></TranslatedContent>;
}

export async function MovementHistoryContent({ locale, messages, userId, month, trip }: Base & Readonly<{ month: string | undefined; trip: string | undefined }>) {
  const copy = messages.movementHistory;
  const tripsPath = "/trips";
  let history: MovementHistory | null = null;
  let failed = false;
  try {
    history = await loadMovementHistory(userId, month, isUuid(trip) ? trip : null, travelerRolesFor(await getCurrentRole()));
  } catch (error) {
    reportTrackingError("historyPage", error);
    failed = true;
  }
  if (!history) {
    return <TranslatedContent locale={locale}><Missing title={failed ? copy.loadError : copy.notFoundTitle} description={copy.notFoundDescription} failed={failed} backHref={`${tripsPath}/${userId}`} backLabel={copy.back} /></TranslatedContent>;
  }
  return <TranslatedContent locale={locale}><MovementHistoryWorkspace key={history.month.key} locale={locale} messages={messages} userId={userId} history={history} tripsPath={tripsPath} /></TranslatedContent>;
}
