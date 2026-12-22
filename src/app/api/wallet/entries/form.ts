import type { WalletError } from "@/features/wallet/model";

const FIELDS = ["requestId", "amount", "occurredOn", "category", "cardId", "description", "addToInventory", "partItemId", "partName", "partUnit", "partQuantity"] as const;

/** The text fields of a spending form. */
export function formFields(form: FormData): Record<string, unknown> {
  return Object.fromEntries(FIELDS.map((field) => [field, form.get(field)]).filter(([, value]) => typeof value === "string"));
}

export function statusOf(error: WalletError): number {
  if (error === "tooLarge") return 413;
  if (error === "notFound") return 404;
  if (error === "forbidden") return 403;
  if (error === "reversed" || error === "alreadyReversed") return 409;
  return 400;
}
