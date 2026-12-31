import "server-only";
import { hasPermission, mayWrite, type Permission } from "@/features/auth/permissions";
import { isLimitedToTask, type CurrentUser } from "@/features/auth/session";
import type { SystemRoleKey } from "@/lib/roles";
import { parseAppealReason } from "@/features/appeals/model";
import { submitAppeal } from "@/features/appeals/server";
import { ASSIGNMENT_STATUSES, type AssignmentStatus } from "@/features/assignments/model";
import { advanceAssignment } from "@/features/assignments/server";
import { ATTACHMENT_MAX_BYTES, isContactId, parseCaption } from "@/features/communications/model";
import { errorFromStore, reportCommunicationError, sendAttachmentMessage } from "@/features/communications/server";
import { readGroupThreadSince, readThreadSince, sendGroupMessage, sendText } from "@/features/communications/thread";
import { isExtensionReason } from "@/features/delays/model";
import { requestExtension, runDelayMonitor } from "@/features/delays/server";
import { parseFaultDescription } from "@/features/faults/model";
import { addFaultPhoto, createFaultReport, ownFaultOfTask } from "@/features/faults/server";
import { parseItemInput, parseMovementInput } from "@/features/inventory/model";
import { createItem, recordMovement, updateItem } from "@/features/inventory/server";
import { dueForDuration, durationForNewCard } from "@/features/maintenance/fault-types";
import { getFaultCategory } from "@/features/maintenance/fault-types-server";
import { isUuid, parseActualCost, parseCardForm, parseInspection, parseLocalDateTime, parseStageInput, parseTaskTitle } from "@/features/maintenance/model";
import { addTask, cardInScope, completeTask, createCard, internalCenterIds, saveInspection, serverBranchOf, setCardStage, updateCard, type Actor } from "@/features/maintenance/server";
import { parsePersonalNote } from "@/features/notes/model";
import { PHOTO_MAX_BYTES } from "@/features/photos/model";
import { uploadMaintenancePhoto } from "@/features/photos/server";
import { parseDescription, parseReply, parseSubject } from "@/features/support/model";
import { createTicket, readAttachments, replyToTicket, supportActorOf } from "@/features/support/server";
import { TRACKING_CONFIG } from "@/features/tracking/config";
import { parseReportPayload } from "@/features/tracking/model";
import { fetchActiveTrip, ingestReport } from "@/features/tracking/server";
import { parseOdometer, tripScopeOf } from "@/features/trips/model";
import { endRecordedTrip } from "@/features/trips/server";
import { startTripOf } from "@/features/trips/start";
import { parseClassifyInput, parseManualInput } from "@/features/wallet/model";
import { classifyEntry, recordManualSpending } from "@/features/wallet/server";
import { parseStartInput, VOICE_MAX_BYTES } from "@/features/work/model";
import { addTaskPhoto, editTask, finishTask, reopenForLateWork, setNotesVoice, startTask, workBranchIds } from "@/features/work/server";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { syncContext } from "./context";
import { recordOfOperation } from "./ledger";
import { isLaterAction } from "./later";
import { LATER_HANDLERS } from "./later-actions";
import type { OpKind } from "./model";

/**
 * How each operation from a device is applied: the same functions, checks and database rules as the page's own
 * button. Nothing the device says about who it is, its role, its branch or its rights is used; the account is the
 * signed-in one and its rights are those it has now.
 */

export type SyncUser = CurrentUser & { role: SystemRoleKey };
type Fields = Readonly<Record<string, unknown>>;
export type HandlerInput = Readonly<{ user: SyncUser; entityId: string | null; payload: Fields; files: ReadonlyMap<string, readonly File[]> }>;
export type HandlerResult = { ok: true; entityId?: string | null; result?: Record<string, unknown> } | { ok: false; error: string; details?: Record<string, unknown> };

type Handler = Readonly<{
  /** null: the page's own action, which checks it by itself. */
  permission: Permission | null;
  also?: Permission;
  /** Allowed while a task is active, exactly as the page's own button is (`AuthorizeOptions.duringTask`). */
  duringTask?: true;
  /** It belongs to the branch the person was in when they recorded it, and is never moved to another. */
  ownBranch?: true;
  run: (input: HandlerInput) => Promise<HandlerResult>;
}>;

const no = (error: string): HandlerResult => ({ ok: false, error });
const done = (entityId?: string | null, result?: Record<string, unknown>): HandlerResult => ({ ok: true, entityId, result });
const fields = (value: unknown): Record<string, unknown> => (value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {});
const actorOf = (user: SyncUser): Actor => ({ id: user.id, unrestricted: user.role === "developer" });

async function bytesOf(files: HandlerInput["files"], field: string, max: number): Promise<Uint8Array | null | "tooLarge"> {
  const file = files.get(field)?.[0];
  if (!file || file.size === 0) return null;
  return file.size > max ? "tooLarge" : new Uint8Array(await file.arrayBuffer());
}

/** A card opened on the device is named by the operation that opened it until it is stored. */
async function cardOf(user: SyncUser, payload: Fields): Promise<string | null> {
  if (isUuid(payload.cardId)) return payload.cardId;
  return isUuid(payload.cardOp) ? recordOfOperation(user.id, payload.cardOp) : null;
}

/** The version of the card the person edited: the page's, or the one their own previous edit made (`after`). */
async function cardVersion(user: SyncUser, payload: Fields): Promise<string | null> {
  if (isUuid(payload.after)) {
    const { data, error } = await createSupabaseAdminClient().from("offline_operations").select("result").eq("id", payload.after).eq("user_id", user.id).eq("status", "applied").maybeSingle();
    if (error) throw new Error(`previous edit could not be read (${error.code})`);
    const version = (data as { result: { updatedAt?: unknown } | null } | null)?.result?.updatedAt;
    if (typeof version === "string") return version;
  }
  return typeof payload.updatedAt === "string" ? payload.updatedAt : null;
}

type CardResult = { ok: true; value?: unknown } | { ok: false; error: string };

/** The answer for a changed card, with its new version. A change an earlier request made is recognized by its history entry. */
async function cardAnswer(user: SyncUser, cardId: string, result: CardResult, event: Readonly<{ kind?: string; stage?: string }>): Promise<HandlerResult> {
  const client = createSupabaseAdminClient();
  const sync = syncContext();
  if (!result.ok) {
    if (!sync?.replay || (result.error !== "stale" && result.error !== "invalid_transition")) return result;
    let query = client.from("maintenance_card_events").select("id").eq("card_id", cardId).eq("actor_id", user.id).gte("created_at", sync.firstAt);
    if (event.kind) query = query.eq("kind", event.kind);
    if (event.stage) query = query.eq("to_stage", event.stage);
    const earlier = await query.limit(1);
    if (earlier.error || (earlier.data ?? []).length === 0) return result;
  }
  const { data } = await client.from("maintenance_cards").select("updated_at").eq("id", cardId).maybeSingle();
  return done(cardId, { updatedAt: (data as { updated_at: string } | null)?.updated_at ?? null });
}

/** Work on the person's own task; when it closed by itself before this arrived, on the task taken up again (2026-12-29). */
async function onOwnTask<T extends { ok: true } | { ok: false; error: string }>(user: SyncUser, reportId: string, work: () => Promise<T>): Promise<T> {
  const result = await work();
  if (result.ok || result.error !== "notActive" || !syncContext()?.late) return result;
  return await reopenForLateWork(user.id, reportId) ? work() : result;
}

/** The files as the forms send them, for the functions that read a form. */
function formOf(files: HandlerInput["files"]): FormData {
  const form = new FormData();
  for (const [field, list] of files) for (const file of list) form.append(field, file);
  return form;
}

export const HANDLERS: Readonly<Record<OpKind, Handler>> = {
  // ── What a page's own action does (`later.ts`) ──
  "page.save": {
    permission: null,
    async run({ payload }) {
      if (!isLaterAction(payload.action) || !Array.isArray(payload.args) || payload.args.length > 6) return no("invalid");
      const result = await LATER_HANDLERS[payload.action](...(payload.args as unknown[]));
      return result.ok ? done() : no(result.error);
    },
  },
  // ── Tasks ──
  "work.start": {
    permission: "work:submit", duringTask: true, ownBranch: true,
    async run({ user, entityId, payload, files }) {
      if (!isUuid(entityId)) return no("invalid");
      const input = parseStartInput(payload);
      if (!input.ok) return input;
      const voice = await bytesOf(files, "voice", VOICE_MAX_BYTES);
      if (voice === "tooLarge") return no("voiceTooLarge");
      const result = await startTask(user.id, user.branchId, input.value, voice ? { bytes: voice } : null, await workBranchIds(user.role, user.branchId), user.role === "carwash", entityId);
      return result.ok ? done(result.id) : result;
    },
  },
  "work.photo": {
    permission: "work:submit", duringTask: true,
    async run({ user, entityId, payload, files }) {
      if (!isUuid(entityId)) return no("notFound");
      if (payload.phase !== "before" && payload.phase !== "after") return no("invalidFile");
      const photo = await bytesOf(files, "photo", PHOTO_MAX_BYTES);
      if (photo === "tooLarge") return no("tooLarge");
      if (!photo) return no("invalidFile");
      const result = await onOwnTask(user, entityId, () => addTaskPhoto(user.id, entityId, payload.phase as "before" | "after", photo));
      return result.ok ? done(entityId, { count: result.count }) : result;
    },
  },
  "work.notes": {
    permission: "work:submit", duringTask: true,
    async run({ user, entityId, payload }) {
      if (!isUuid(entityId)) return no("notFound");
      const result = await onOwnTask(user, entityId, () => editTask(user.id, entityId, { notes: payload.notes }));
      return result.ok ? done(entityId) : result;
    },
  },
  "work.voice": {
    permission: "work:submit", duringTask: true,
    async run({ user, entityId, files }) {
      if (!isUuid(entityId)) return no("notFound");
      const voice = await bytesOf(files, "voice", VOICE_MAX_BYTES);
      if (voice === "tooLarge") return no("voiceTooLarge");
      const result = await onOwnTask(user, entityId, () => setNotesVoice(user.id, entityId, voice ? { bytes: voice } : null));
      return result.ok ? done(entityId, { url: result.url }) : result;
    },
  },
  "work.finish": {
    permission: "work:submit", duringTask: true,
    async run({ user, entityId, payload, files }) {
      if (!isUuid(entityId)) return no("notFound");
      const voice = await bytesOf(files, "voice", VOICE_MAX_BYTES);
      if (voice === "tooLarge") return no("voiceTooLarge");
      const result = await onOwnTask(user, entityId, async () => {
        if (voice || payload.removeVoice === true) {
          const kept = await setNotesVoice(user.id, entityId, voice ? { bytes: voice } : null);
          // No longer in progress: perhaps finished by this same operation earlier, which `finishTask` recognizes.
          if (!kept.ok && kept.error !== "notActive") return kept;
        }
        // Written or recorded, never both.
        return finishTask(user.id, entityId, voice ? { ...payload, notes: "" } : payload);
      });
      return result.ok ? done(entityId, { status: result.status }) : result;
    },
  },
  "work.fault": {
    permission: "work:submit", duringTask: true,
    async run({ user, entityId, payload, files }) {
      if (!isUuid(entityId)) return no("notFound");
      if (!isUuid(payload.category)) return no("invalidCategory");
      const voice = await bytesOf(files, "voice", VOICE_MAX_BYTES);
      if (voice === "tooLarge") return no("voiceTooLarge");
      const description = parseFaultDescription(payload.description, voice !== null);
      if (!description.ok) return description;
      const category = payload.category;
      const result = await onOwnTask(user, entityId, () => createFaultReport(user.id, entityId, { categoryId: category, description: description.value, voice }));
      return result.ok ? done(entityId, { ...result.value }) : result;
    },
  },
  "work.faultPhoto": {
    permission: "work:submit", duringTask: true,
    async run({ user, entityId, files }) {
      const faultId = isUuid(entityId) ? await ownFaultOfTask(user.id, entityId) : null;
      if (!faultId) return no("notFound");
      const photo = await bytesOf(files, "photo", PHOTO_MAX_BYTES);
      if (photo === "tooLarge") return no("tooLarge");
      if (!photo) return no("invalidFile");
      const result = await addFaultPhoto(user.id, faultId, photo);
      return result.ok ? done(entityId, { count: result.value.count }) : result;
    },
  },
  "assigned.advance": {
    permission: "tasks:assigned", duringTask: true,
    async run({ user, entityId, payload }) {
      if (!isUuid(entityId) || !(ASSIGNMENT_STATUSES as readonly unknown[]).includes(payload.from)) return no("notFound");
      const result = await advanceAssignment(user.id, entityId.toLowerCase(), payload.from as AssignmentStatus);
      return result.ok ? done(entityId, { status: result.status }) : result;
    },
  },
  // ── Trips ──
  "trip.start": {
    permission: "trips:own", also: "tracking:report", duringTask: true, ownBranch: true,
    async run({ user, entityId, payload, files }) {
      if (!isUuid(entityId)) return no("invalid");
      const voice = await bytesOf(files, "voice", VOICE_MAX_BYTES);
      if (voice === "tooLarge") return no("voice");
      const result = await startTripOf(user, payload, entityId, voice);
      return result.ok ? done(entityId) : { ok: false, error: result.error, details: result.lastOdometerKm === undefined ? undefined : { lastOdometerKm: result.lastOdometerKm } };
    },
  },
  "trip.points": {
    permission: "tracking:report", duringTask: true,
    async run({ user, entityId, payload }) {
      if (!isUuid(entityId)) return no("invalid");
      const points = Array.isArray(payload.points) ? payload.points : null;
      if (!points || points.length > TRACKING_CONFIG.maxPointsPerBatch) return no("invalid");
      if (!(await fetchActiveTrip(createSupabaseAdminClient(), user.id, entityId))) return no("noTrip");
      const now = Date.now();
      // Device times are moved by as much as the device's clock was wrong, as the operation's own time is.
      const skew = syncContext()?.skew ?? 0;
      const shift = Math.abs(skew) > 60_000 ? skew : 0;
      const moved = points.map((point) => ({ ...fields(point), recordedAt: Number(fields(point).recordedAt) + shift }));
      const parsed = parseReportPayload({ points: moved, status: null, health: null }, now, TRACKING_CONFIG.retentionDays * 86_400_000);
      if (!parsed) return no("invalid");
      const result = await ingestReport(user.id, parsed, now, entityId);
      return done(entityId, { accepted: result.accepted, dropped: result.dropped });
    },
  },
  "trip.end": {
    permission: "trips:own", also: "tracking:report", duringTask: true,
    async run({ user, entityId, payload }) {
      if (!isUuid(entityId)) return no("noTrip");
      const odometer = parseOdometer(payload.odometer);
      if (odometer === undefined) return no("odometer");
      const result = await endRecordedTrip(actorOf(user), tripScopeOf(user.permissions, user.role), entityId, odometer);
      return result.ok ? done(entityId) : result;
    },
  },
  // ── Notes and appeals ──
  "note.save": {
    permission: "work:submit", duringTask: true,
    async run({ user, payload }) {
      const body = parsePersonalNote(payload.body);
      if (body === null) return no("invalid");
      const sync = syncContext();
      const { error } = await createSupabaseAdminClient().from("personal_notes").insert({ ...(sync ? { id: sync.opId } : {}), author_id: user.id, body, ...(sync?.late ? { created_at: new Date(sync.at).toISOString() } : {}) });
      if (error && !(error.code === "23505" && sync?.replay)) return no("failed");
      return done(sync?.opId ?? null);
    },
  },
  "appeal.submit": {
    permission: "appeals:submit",
    async run({ user, entityId, payload }) {
      if (!isUuid(entityId)) return no("notFound");
      const reason = parseAppealReason(payload.reason);
      if (reason === null) return no("reason");
      const result = await submitAppeal(user.id, entityId, reason);
      if (result.ok) return done(entityId);
      if (result.error !== "alreadyAppealed" || !syncContext()?.replay) return result;
      const earlier = await createSupabaseAdminClient().from("work_report_appeals").select("id").eq("report_id", entityId).eq("worker_id", user.id).gte("created_at", syncContext()!.firstAt).limit(1);
      return (earlier.data ?? []).length > 0 ? done(entityId) : result;
    },
  },
  // ── Maintenance cards ──
  "card.create": {
    permission: "maintenance:manage", ownBranch: true,
    async run({ user, payload }) {
      const client = createSupabaseAdminClient();
      const [branchId, centerIds] = await Promise.all([serverBranchOf(client, user.id), internalCenterIds(client)]);
      const parsed = parseCardForm({ ...payload, branchId }, { requireVehicle: true, internalCenterIds: centerIds });
      if (!parsed.ok) return parsed;
      const category = await getFaultCategory(parsed.value.faultType);
      if (!category || category.hidden) return no("fault_type");
      const duration = durationForNewCard(category, payload.faultDays, payload.faultUnit);
      if (duration === null) return no("fault_days");
      const result = await createCard(actorOf(user), { ...parsed.value, dueAt: dueForDuration(Date.now(), duration) });
      return result.ok ? cardAnswer(user, result.value, result, {}) : result;
    },
  },
  "card.update": {
    permission: "maintenance:manage",
    async run({ user, payload }) {
      const [cardId, version] = [await cardOf(user, payload), await cardVersion(user, payload)];
      if (!cardId || !version) return no("not_found");
      const input = fields(payload.input);
      const parsed = parseCardForm(input, { requireVehicle: false, internalCenterIds: await internalCenterIds(createSupabaseAdminClient()) });
      if (!parsed.ok) return parsed;
      const actualCost = parseActualCost(input.actualCost);
      if (actualCost === undefined) return no("invalid");
      return cardAnswer(user, cardId, await updateCard(actorOf(user), cardId, parsed.value, actualCost, version), { kind: "updated" });
    },
  },
  "card.stage": {
    permission: "maintenance:manage",
    async run({ user, payload }) {
      const [cardId, version] = [await cardOf(user, payload), await cardVersion(user, payload)];
      if (!cardId) return no("not_found");
      const parsed = parseStageInput(fields(payload.input));
      if (!parsed.ok) return parsed;
      return cardAnswer(user, cardId, await setCardStage(actorOf(user), cardId, parsed.value, version), { stage: parsed.value.next });
    },
  },
  "card.inspection": {
    permission: "maintenance:manage",
    async run({ user, payload }) {
      const [cardId, version] = [await cardOf(user, payload), await cardVersion(user, payload)];
      if (!cardId || !version) return no("not_found");
      const parsed = parseInspection(fields(payload.input));
      if (!parsed.ok) return parsed;
      return cardAnswer(user, cardId, await saveInspection(actorOf(user), cardId, parsed.value, version), {});
    },
  },
  "card.addTask": {
    permission: "maintenance:manage",
    async run({ user, payload }) {
      const cardId = await cardOf(user, payload);
      const title = parseTaskTitle(payload.title);
      if (!cardId || title === null) return no("task");
      return cardAnswer(user, cardId, await addTask(actorOf(user), cardId, title), {});
    },
  },
  "card.completeTask": {
    permission: "maintenance:manage",
    async run({ user, payload }) {
      const cardId = await cardOf(user, payload);
      if (!cardId || !isUuid(payload.taskId)) return no("task");
      return cardAnswer(user, cardId, await completeTask(actorOf(user), cardId, payload.taskId), {});
    },
  },
  "card.photo": {
    permission: "maintenance-photos:upload",
    async run({ user, payload, files }) {
      const cardId = await cardOf(user, payload);
      if (!cardId) return no("invalidCard");
      const photo = await bytesOf(files, "photo", PHOTO_MAX_BYTES);
      if (photo === "tooLarge") return no("tooLarge");
      if (!photo) return no("invalidFile");
      const place = fields(payload.location);
      const location = typeof place.lat === "number" && typeof place.lng === "number" && Number.isFinite(place.lat) && Number.isFinite(place.lng) ? { lat: place.lat, lng: place.lng } : null;
      const result = await uploadMaintenancePhoto({ userId: user.id, unrestricted: user.role === "developer", cardId, bytes: photo, location });
      return result.ok ? done(cardId, { photo: result.photo }) : result;
    },
  },
  "card.extension": {
    permission: "maintenance:manage",
    async run({ user, payload }) {
      const cardId = await cardOf(user, payload);
      const dueAt = parseLocalDateTime(payload.due);
      if (!cardId || !isExtensionReason(payload.reason) || !dueAt) return no("invalid");
      if (!(await cardInScope(createSupabaseAdminClient(), actorOf(user), cardId))) return no("not_found");
      const text = typeof payload.text === "string" && payload.text.trim() ? payload.text.trim().slice(0, 500) : null;
      const result = await requestExtension(user.id, cardId, payload.reason, text, dueAt);
      if (result.ok) await runDelayMonitor();
      // A request is already waiting for the card: this very one, when an earlier request stored it.
      else if (!(result.error === "pending" && syncContext()?.replay)) return result;
      return done(cardId);
    },
  },
  // ── Bank account and inventory ──
  "wallet.spend": {
    permission: "wallet:own", ownBranch: true,
    async run({ user, payload, files }) {
      const invoice = await bytesOf(files, "invoice", PHOTO_MAX_BYTES);
      if (invoice === "tooLarge") return no("tooLarge");
      if (!invoice) return no("invoiceRequired");
      const input = parseManualInput({ ...payload, requestId: syncContext()?.opId });
      if (!input.ok) return input;
      const result = await recordManualSpending(user.id, user.branchId, input.value, invoice);
      return result.ok ? done(null, { number: result.number }) : result;
    },
  },
  "wallet.classify": {
    permission: "wallet:own", ownBranch: true,
    async run({ user, entityId, payload, files }) {
      if (!isUuid(entityId)) return no("notFound");
      const invoice = await bytesOf(files, "invoice", PHOTO_MAX_BYTES);
      if (invoice === "tooLarge") return no("tooLarge");
      const input = parseClassifyInput(payload);
      if (!input.ok) return input;
      const result = await classifyEntry(user.id, user.branchId, entityId, input.value, invoice);
      return result.ok ? done(entityId, { number: result.number }) : result;
    },
  },
  "inventory.item": {
    permission: "inventory:manage", ownBranch: true,
    async run({ user, entityId, payload }) {
      const parsed = parseItemInput(fields(payload.input));
      if (!parsed.ok) return parsed;
      if (!user.branchId) return no("noBranch");
      if (!isUuid(entityId)) return no("notFound");
      return payload.create === true ? createItem(user.id, user.branchId, parsed.value, entityId) : updateItem(user.branchId, entityId, parsed.value);
    },
  },
  "inventory.move": {
    permission: "inventory:manage", ownBranch: true,
    async run({ user, payload }) {
      const parsed = parseMovementInput({ ...payload, requestId: syncContext()?.opId });
      if (!parsed.ok) return parsed;
      if (!user.branchId) return no("noBranch");
      const result = await recordMovement(user.id, user.branchId, parsed.value, (cardId) => cardInScope(createSupabaseAdminClient(), { id: user.id, unrestricted: false }, cardId));
      return result.ok ? done(result.id) : result;
    },
  },
  // ── Messages and support ──
  "chat.send": {
    permission: "communications:manage",
    async run({ user, payload, files }) {
      const group = payload.groupId !== undefined && payload.groupId !== null;
      const target = group ? payload.groupId : payload.contactId;
      const replyTo = payload.replyTo ?? null;
      const sync = syncContext();
      const file = files.get("attachment")?.[0];
      if (!file) {
        if (sync?.replay) {
          const since = group ? await readGroupThreadSince(user.id, target, sync.firstAt) : await readThreadSince(user.id, target, sync.firstAt);
          if (!since.ok) return since;
          const text = typeof payload.body === "string" ? payload.body.trim() : "";
          const found = since.update?.messages.find((message) => message.senderId === user.id && message.body === text);
          if (found) return done(null, { message: found });
        }
        const result = group ? await sendGroupMessage(target, payload.body, replyTo) : await sendText(user.id, target, payload.body, replyTo);
        return result.ok ? done(null, { message: result.message }) : result;
      }
      if (!isContactId(target) || target === user.id) return no("forbidden");
      const caption = parseCaption(payload.body);
      if (caption === null || (replyTo !== null && !isContactId(replyTo))) return no("invalid");
      if (file.size > ATTACHMENT_MAX_BYTES) return no("tooLarge");
      try {
        const result = await sendAttachmentMessage(user.id, { kind: group ? "group" : "direct", id: target }, caption, new Uint8Array(await file.arrayBuffer()), replyTo as string | null);
        return result.ok ? done(null, { message: result.message }) : result;
      } catch (error) {
        reportCommunicationError("syncAttachment", error);
        return no(errorFromStore(error));
      }
    },
  },
  "support.create": {
    permission: "support:use",
    async run({ user, payload, files }) {
      const subject = parseSubject(payload.subject), description = parseDescription(payload.description);
      if (subject === null || description === null) return no("invalid");
      const images = await readAttachments(formOf(files));
      if (!images.ok) return images;
      const result = await createTicket(supportActorOf(user), { subject, description, images: images.images });
      return result.ok ? done(result.detail.ticket.id) : result;
    },
  },
  "support.reply": {
    permission: "support:use",
    async run({ user, entityId, payload, files }) {
      const body = parseReply(payload.body);
      if (!isUuid(entityId)) return no("notFound");
      if (body === null) return no("invalid");
      const images = await readAttachments(formOf(files));
      if (!images.ok) return images;
      const result = await replyToTicket(supportActorOf(user), entityId, { body, images: images.images });
      return result.ok ? done(entityId) : result;
    },
  },
};

/** The rules every operation passes before it is applied (the same as `authorize`, for an account already verified). */
export async function refusalOf(kind: OpKind, user: SyncUser, recordedBranch: string | null): Promise<string | null> {
  const handler = HANDLERS[kind];
  for (const permission of [handler.permission, handler.also]) {
    if (permission && (!hasPermission(user.role, permission) || !mayWrite(user.role, permission))) return "forbidden";
  }
  if (handler.ownBranch && (recordedBranch ?? null) !== (user.branchId ?? null)) return "branchChanged";
  if (!handler.duringTask && await isLimitedToTask(user)) return "activeTask";
  return null;
}
