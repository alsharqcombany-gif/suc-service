/**
 * Changes of a page that wait on the device and are made by the page's own action once the connection is back (user
 * request 2026-12-31): operation `page.save`, payload `{ action, args }`. Only these: what gives or takes away access,
 * money of the vault, a decision somebody waits for, and what the server's clock decides still need a connection
 * (docs/offline/01-AUDIT.md, C). Pure, shared by both sides.
 */
export const LATER_ACTIONS = [
  "tasks.assign", "tasks.assignDriver",
  "workshops.save", "workshops.active", "workshops.rate",
  "cards.requestUpdate", "service.last",
  "appeals.withdraw", "saved.toggle",
  "support.change",
  "chat.edit", "chat.delete", "chat.pin", "chat.archive",
  "announcements.send",
] as const;
export type LaterAction = (typeof LATER_ACTIONS)[number];
export const isLaterAction = (value: unknown): value is LaterAction => (LATER_ACTIONS as readonly unknown[]).includes(value);

/** Making one of these twice does what making it once does: also kept when the server may have it but its answer was lost. */
const REPEATABLE: ReadonlySet<LaterAction> = new Set(["workshops.active", "workshops.rate", "service.last", "saved.toggle", "support.change", "chat.edit", "chat.delete", "chat.pin", "chat.archive", "announcements.send"]);
export const isRepeatable = (action: LaterAction) => REPEATABLE.has(action);

/** Which change an operation makes; null for the other kinds. */
export const laterActionOf = (op: Readonly<{ kind: string; payload: Readonly<Record<string, unknown>> }>): LaterAction | null =>
  (op.kind === "page.save" && isLaterAction(op.payload.action) ? op.payload.action : null);
