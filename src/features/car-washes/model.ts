/**
 * Car Washes (المغسلة, user request 2026-12-15): a Worker-managed directory of
 * the car washes their branch uses. Pure parsing and filtering (no I/O).
 * Visible to Workers only, each to their own server-held branch; only the
 * Worker who added a car wash edits or deactivates it.
 */

export const CAR_WASH_STATUSES = ["active", "inactive"] as const;
export type CarWashStatus = (typeof CAR_WASH_STATUSES)[number];

export const CAR_WASH_ERRORS = ["invalid", "name", "phone", "duplicate", "branch", "not_found", "forbidden", "stale", "failed"] as const;
export type CarWashError = (typeof CAR_WASH_ERRORS)[number];

export type CarWash = Readonly<{
  id: string;
  name: string;
  address: string | null;
  contactName: string | null;
  contactPhone: string | null;
  notes: string | null;
  status: CarWashStatus;
  createdBy: string;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
  /** The viewer added it, so may edit or deactivate it. */
  mine: boolean;
}>;

export type CarWashInput = Readonly<{
  name: string;
  address: string | null;
  contactName: string | null;
  contactPhone: string | null;
  notes: string | null;
}>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PHONE = /^\+?[0-9 ()-]{6,20}$/;
const line = (value: unknown): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");
const block = (value: unknown): string => (typeof value === "string" ? value.replace(/\r\n/g, "\n").trim() : "");

export function isCarWashId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/** Validates the add/edit form. Branch and creator are never taken from the form. */
export function parseCarWashForm(source: Readonly<Record<string, unknown>>): { ok: true; value: CarWashInput } | { ok: false; error: CarWashError } {
  const name = line(source.name);
  if (name.length < 2 || name.length > 150) return { ok: false, error: "name" };
  const address = line(source.address);
  const contactName = line(source.contactName);
  const contactPhone = line(source.contactPhone);
  const notes = block(source.notes);
  if (address.length > 200 || contactName.length > 100 || notes.length > 2000) return { ok: false, error: "invalid" };
  if (contactPhone && !PHONE.test(contactPhone)) return { ok: false, error: "phone" };
  return {
    ok: true,
    value: {
      name,
      address: address || null,
      contactName: contactName || null,
      contactPhone: contactPhone || null,
      notes: notes || null,
    },
  };
}

/** Case-insensitive search over name, address, contact and notes, with an optional status. Active first, then by name. */
export function searchCarWashes(list: readonly CarWash[], query: string, status: string): CarWash[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return list
    .filter((item) => !status || item.status === status)
    .filter((item) => {
      if (terms.length === 0) return true;
      const haystack = [item.name, item.address, item.contactName, item.contactPhone, item.notes, item.createdByName].filter(Boolean).join(" ").toLowerCase();
      return terms.every((term) => haystack.includes(term));
    })
    .sort((a, b) => Number(a.status === "inactive") - Number(b.status === "inactive") || a.name.localeCompare(b.name, "ar"));
}
