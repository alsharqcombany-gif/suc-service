import { NextResponse } from "next/server";
import { authorizeRequest } from "@/features/auth/session";
import { runInSync } from "@/features/offline/context";
import { offlineMode } from "@/features/offline/flag";
import { HANDLERS, refusalOf, type SyncUser } from "@/features/offline/handlers";
import { claimOperation, payloadHash, settleOperation } from "@/features/offline/ledger";
import { answerFor, eventTimeOf, isOpKind, MAX_AGE_MS, MAX_WIRE_OPS, type OpAnswer, type WireOp } from "@/features/offline/model";
import { isSameOriginRequest } from "@/lib/http/same-origin";

/** A photo from a slow phone connection may take a while to arrive in full. */
export const maxDuration = 60;

const noStore = { "Cache-Control": "private, no-store" };
const MAX_BODY_BYTES = 12 * 1024 * 1024;
/** What is not begun by then is left for the next request instead of being cut off half way. */
const BEGIN_WITHIN_MS = 40_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const isId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isTime = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

function parseOp(value: unknown): WireOp | null {
  const op = value as Partial<WireOp> | null;
  if (!op || typeof op !== "object" || !isId(op.id) || !isId(op.userId) || !isOpKind(op.kind) || !isTime(op.capturedAt) || !Number.isInteger(op.fileCount)) return null;
  if (op.entityId !== null && !isId(op.entityId)) return null;
  if (op.branchId !== null && !isId(op.branchId)) return null;
  if (!op.payload || typeof op.payload !== "object" || Array.isArray(op.payload)) return null;
  if (!Array.isArray(op.needs) || !op.needs.every(isId)) return null;
  return { id: op.id, userId: op.userId, kind: op.kind, entityId: op.entityId, branchId: op.branchId, role: typeof op.role === "string" ? op.role.slice(0, 40) : null, payload: op.payload, needs: op.needs, capturedAt: op.capturedAt, confirmed: op.confirmed === true, fileCount: op.fileCount as number };
}

/**
 * Applies what a device recorded, in order. Each operation is claimed by its id in `offline_operations`, so one that
 * arrives again gets its first answer and is not applied twice. The account is the signed-in one; its rights and
 * branch are read now, not taken from the device. One operation's failure does not stop the others.
 */
export async function POST(request: Request) {
  if (!isSameOriginRequest(request)) return NextResponse.json({ error: "forbidden" }, { status: 403, headers: noStore });
  if (Number(request.headers.get("content-length") ?? "0") > MAX_BODY_BYTES) return NextResponse.json({ error: "tooLarge" }, { status: 413, headers: noStore });
  const auth = await authorizeRequest(undefined, { duringTask: true });
  if (!auth.ok) return auth.response;
  if (!(await offlineMode(auth.user.role))) return NextResponse.json({ error: "disabled" }, { status: 409, headers: noStore });

  const started = Date.now();
  let form: FormData;
  let ops: WireOp[];
  let sentAt: number;
  try {
    form = await request.formData();
    const body = JSON.parse(String(form.get("body"))) as { sentAt?: unknown; ops?: unknown };
    const parsed = Array.isArray(body.ops) && body.ops.length <= MAX_WIRE_OPS ? body.ops.map(parseOp) : [];
    if (!isTime(body.sentAt) || parsed.length === 0 || parsed.some((op) => op === null)) throw new Error("invalid");
    ops = parsed as WireOp[];
    sentAt = body.sentAt;
  } catch {
    return NextResponse.json({ error: "invalid" }, { status: 400, headers: noStore });
  }

  const answers: OpAnswer[] = [];
  const open = new Set<string>();
  for (const op of ops) {
    // Something it needs was in this request and is not stored: it would fail for a reason that is not its own.
    const answer: OpAnswer = op.needs.some((id) => open.has(id)) || Date.now() - started > BEGIN_WITHIN_MS
      ? { id: op.id, status: "skipped" }
      : await apply(auth.user, op, filesOf(form, op.id), sentAt);
    if (answer.status !== "applied") open.add(op.id);
    answers.push(answer);
  }
  return NextResponse.json({ now: Date.now(), answers }, { headers: noStore });
}

function filesOf(form: FormData, opId: string): Map<string, File[]> {
  const files = new Map<string, File[]>();
  for (const [name, value] of form.entries()) {
    if (value instanceof File && name.startsWith(`${opId}/`)) {
      const field = name.slice(opId.length + 1);
      files.set(field, [...(files.get(field) ?? []), value]);
    }
  }
  return files;
}

async function apply(user: SyncUser, op: WireOp, files: Map<string, File[]>, sentAt: number): Promise<OpAnswer> {
  // Never under another account's name, whoever is signed in on the device now.
  if (op.userId !== user.id.toLowerCase()) return { id: op.id, status: "rejected", error: "wrongAccount" };
  try {
    const now = Date.now();
    const time = eventTimeOf(op.capturedAt, sentAt, now);
    const contents = [];
    for (const [field, list] of files) for (const file of list) contents.push({ field, bytes: new Uint8Array(await file.arrayBuffer()) });
    if (contents.length !== op.fileCount) return { id: op.id, status: "retry", error: "filesMissing" };
    const claim = await claimOperation({
      id: op.id, userId: user.id, kind: op.kind, entityId: op.entityId, role: user.role, branchId: user.branchId,
      hash: payloadHash(op.kind, op.payload, contents), capturedAt: time.at,
    }, now);
    if (claim.state === "applied") return { id: op.id, status: "applied", result: claim.result, at: claim.at };
    if (claim.state === "busy") return { id: op.id, status: "retry", error: "busy" };
    if (claim.state === "refused") return { id: op.id, status: "rejected", error: claim.error };

    const settle = async (error: string, details?: Record<string, unknown>): Promise<OpAnswer> => {
      const status = answerFor(error);
      await settleOperation(op.id, claim.attempt, { status: status === "wait" ? "retry" : status, error, result: details });
      return { id: op.id, status, error, result: details };
    };
    if (sentAt - op.capturedAt > MAX_AGE_MS && !op.confirmed) return await settle("tooOld");
    const refusal = await refusalOf(op.kind, user, op.branchId);
    if (refusal) return await settle(refusal);

    const outcome = await runInSync({ opId: op.id, at: time.at, late: time.late, skew: now - sentAt, replay: claim.replay, firstAt: claim.firstAt }, () =>
      HANDLERS[op.kind].run({ user, entityId: op.entityId, payload: op.payload, files }));
    if (!outcome.ok) return await settle(outcome.error, outcome.details);
    // The record it made: a card opened on the device has no other id there.
    const result = { ...(outcome.entityId ? { id: outcome.entityId } : {}), ...outcome.result };
    await settleOperation(op.id, claim.attempt, { status: "applied", result, entityId: outcome.entityId });
    return { id: op.id, status: "applied", result, at: Date.now() };
  } catch (error) {
    // No content in the log: only the kind and the error's own name and message.
    console.error("sync", op.kind, error instanceof Error ? `${error.name}: ${error.message}` : "unknown");
    // The claim lapses by itself; the next attempt looks for what this one may have stored.
    return { id: op.id, status: "retry", error: "failed" };
  }
}
