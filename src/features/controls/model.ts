import { isSystemRoleKey, type SystemRoleKey } from "../../lib/roles";
import { offlineRoles } from "../offline/switch";
import { deletionEnabled } from "../retention/files";

/**
 * The Developer's switches (user request 2026-12-28), kept in `system_controls` (migration 20261228210000). A switch
 * never used has no row: the services that had a server variable follow it, and the rest are open. Pure.
 */
export const CONTROL_KEYS = ["maintenance", "registration", "messages", "translation", "offline", "photo_deletion", "voice_deletion", "account_erasure"] as const;
export type ControlKey = (typeof CONTROL_KEYS)[number];
export type SwitchKey = Exclude<ControlKey, "offline">;

export type Controls = Readonly<{
  /** Closed to everyone but the Admin and the Developer. */
  maintenance: boolean;
  /** New registration requests are accepted. */
  registration: boolean;
  /** Staff may send chat messages. */
  messages: boolean;
  /** Texts are sent to Google (a key is needed too). */
  translation: boolean;
  /** As OFFLINE_MODE: "on", "drain", or the roles it is on for; undefined: off. */
  offline: string | undefined;
  photo_deletion: boolean;
  voice_deletion: boolean;
  account_erasure: boolean;
}>;

type Env = Readonly<Record<string, string | undefined>>;

/** What holds while nobody has used a switch: what the server's variables say, as before the switches existed. */
export function defaultControls(env: Env): Controls {
  return {
    maintenance: false, registration: true, messages: true, translation: true,
    offline: env.OFFLINE_MODE,
    photo_deletion: deletionEnabled("photo", env), voice_deletion: deletionEnabled("voice", env), account_erasure: env.ACCOUNT_ERASURE_ENABLED === "true",
  };
}

/** The switches that could not be read: nothing is deleted on a guess, and nobody is locked out by one. */
export function unreadControls(env: Env): Controls {
  return { ...defaultControls(env), photo_deletion: false, voice_deletion: false, account_erasure: false };
}

/** Only roles that do work without a connection may be named. The Developer's own pages gain nothing from it. */
export const OFFLINE_CHOICES = ["worker", "driver", "supervisor", "carwash", "followup", "applications", "admin"] as const satisfies readonly SystemRoleKey[];

/** A value for a switch, checked; null when it is not one. Offline work takes the roles; none ends it without losing what devices hold. */
export function parseControlValue(key: ControlKey, value: unknown): boolean | string | null {
  if (key !== "offline") return typeof value === "boolean" ? value : null;
  if (!Array.isArray(value) || !value.every((role): role is SystemRoleKey => typeof role === "string" && isSystemRoleKey(role) && OFFLINE_CHOICES.some((known) => known === role))) return null;
  const roles = OFFLINE_CHOICES.filter((role) => value.includes(role));
  return roles.length === 0 ? "drain" : roles.length === OFFLINE_CHOICES.length ? "on" : roles.join(",");
}

export const isControlKey = (value: unknown): value is ControlKey => CONTROL_KEYS.some((key) => key === value);

/** The stored rows over the defaults; a row this version does not understand is ignored. */
export function controlsFrom(rows: readonly { key: string; value: unknown }[], env: Env): Controls {
  const controls: Record<string, boolean | string | undefined> = { ...defaultControls(env) };
  for (const { key, value } of rows) {
    if (isControlKey(key) && typeof value === (key === "offline" ? "string" : "boolean")) controls[key] = value as boolean | string;
  }
  return controls as Controls;
}

export const offlineRolesOf = (controls: Controls): SystemRoleKey[] => OFFLINE_CHOICES.filter(offlineRoles(controls.offline));

/** Who stays in while the system is closed. An account without a role is refused before this. */
export const worksInMaintenance = (role: SystemRoleKey | null): boolean => role === "admin" || role === "developer";
