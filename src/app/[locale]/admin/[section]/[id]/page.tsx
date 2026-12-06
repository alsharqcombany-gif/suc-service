import { notFound } from "next/navigation";
import { TripDetailWorkspace } from "@/components/admin/trip-detail-workspace";
import { AppShell } from "@/components/layout/app-shell";
import { hasPermission } from "@/features/auth/permissions";
import { requireUser } from "@/features/auth/session";
import { listUserPhotos, reportPhotoError } from "@/features/photos/server";
import { isUuid } from "@/features/tracking/model";
import { loadTripDetail, reportTrackingError } from "@/features/tracking/server";
import { getMessages } from "@/i18n/dictionaries";
import { isLocale } from "@/i18n/config";

/** Admin trip detail for one tracked supervisor: /[locale]/admin/trips/[userId] (`tracking:manage`). */
export default async function AdminTripDetailRoute({ params }: { params: Promise<{ locale: string; section: string; id: string }> }) {
  const { locale: localeParam, section, id } = await params;
  if (!isLocale(localeParam) || section !== "trips" || !isUuid(id)) notFound();

  const user = await requireUser(localeParam, { permission: "dashboard:admin", returnTo: `/${localeParam}/admin/trips/${id}` });
  if (!hasPermission(user.role, "tracking:manage")) notFound();
  const messages = await getMessages(localeParam);
  const copy = messages.tripDetail;

  let detail = null;
  let failed = false;
  try {
    detail = await loadTripDetail(id);
  } catch (error) {
    reportTrackingError("detailPage", error);
    failed = true;
  }
  const photos = detail ? await listUserPhotos(id).catch((error: unknown) => { reportPhotoError("detailPhotos", error); return null; }) : null;

  return (
    <AppShell locale={localeParam} messages={messages} activeRole="admin" activeAdminPage="trips" user={user}>
      {detail ? (
        <TripDetailWorkspace locale={localeParam} messages={messages} userId={id} initial={detail} photos={photos} />
      ) : (
        <article className="panel span-all">
          <div className="empty-state centered" role={failed ? "alert" : undefined}>
            <strong>{failed ? copy.loadError : copy.notFoundTitle}</strong>
            {failed ? null : <p>{copy.notFoundDescription}</p>}
            <a className="btn secondary" href={`/${localeParam}/admin/trips`}>{copy.back}</a>
          </div>
        </article>
      )}
    </AppShell>
  );
}
