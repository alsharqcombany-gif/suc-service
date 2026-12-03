import type { AuthFieldKey } from "@/i18n/types";

export const authFormFields = {
  login: ["email", "password"],
} as const satisfies Record<"login", readonly AuthFieldKey[]>;
