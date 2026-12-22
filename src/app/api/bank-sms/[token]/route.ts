import { NextResponse } from "next/server";
import { SMS_MAX_LENGTH } from "@/features/wallet/sms";
import { receiveBankText, reportWalletError } from "@/features/wallet/server";

/**
 * A supervisor's private bank text address (2026-12-22): their phone (an SMS forwarder on Android, a
 * Shortcuts automation on iPhone) posts each text from the bank here. No session: the address token
 * is the credential (only its SHA-256 is stored; relinking replaces it). Accepts plain text, JSON
 * (`message`, `text`, `body`, `msg`, `sms` or `content`) or a form. An unknown token gets a bare 404.
 */

export const dynamic = "force-dynamic";
const noStore = { "Cache-Control": "private, no-store" };
const FIELDS = ["message", "text", "body", "msg", "sms", "content"];

function pick(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value && typeof value === "object") {
    for (const field of FIELDS) {
      const found = (value as Record<string, unknown>)[field];
      if (typeof found === "string" && found.trim()) return found;
    }
  }
  return null;
}

async function readText(request: Request): Promise<string | null> {
  const type = request.headers.get("content-type") ?? "";
  const raw = await request.text();
  if (raw.length > SMS_MAX_LENGTH * 4) return null;
  if (type.includes("application/json") || /^\s*[{"]/.test(raw)) {
    try { return pick(JSON.parse(raw)); } catch { /* not JSON: the text itself */ }
  }
  if (type.includes("application/x-www-form-urlencoded")) return pick(Object.fromEntries(new URLSearchParams(raw)));
  return raw;
}

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > SMS_MAX_LENGTH * 4) return NextResponse.json({ error: "tooLarge" }, { status: 413, headers: noStore });
  const text = await readText(request).catch(() => null);
  if (!text || text.trim().length < 8) return NextResponse.json({ error: "empty" }, { status: 400, headers: noStore });
  try {
    const result = await receiveBankText(token, text.slice(0, SMS_MAX_LENGTH));
    if (result === null) return NextResponse.json({ error: "notFound" }, { status: 404, headers: noStore });
    if (result === "limited") return NextResponse.json({ error: "limited" }, { status: 429, headers: noStore });
    return NextResponse.json({ outcome: result.outcome }, { status: result.outcome === "recorded" ? 201 : 200, headers: noStore });
  } catch (error) {
    reportWalletError("receive", error);
    return NextResponse.json({ error: "failed" }, { status: 503, headers: noStore });
  }
}
