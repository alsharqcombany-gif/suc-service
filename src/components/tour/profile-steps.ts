import { isValidIdNumber } from "@/features/auth/profile";
import type { TourStepId } from "@/features/tour/steps";
import { isCompleteSaudiPhone } from "@/lib/phone";
import { seen } from "./tour-screen";

/**
 * The first-time details form as the tour sees it. The person fills in the real form, so the tour follows the form: it
 * waits for a detail before going on, and goes back to one the form asks for again.
 */
const FORM = ".account-profile-form";
const FIRST_PART: readonly TourStepId[] = ["picture", "birthDate", "phone", "next"];
const SECOND_PART: readonly TourStepId[] = ["nationality", "idNumber", "branch", "shift", "back", "finish"];
const DETAILS = ["birthDate", "phone", "nationality", "idNumber", "branch", "shift"] as const;
type Detail = (typeof DETAILS)[number];

const isDetail = (id: TourStepId): id is Detail => DETAILS.some((name) => name === id);
const control = (name: Detail) => document.querySelector<HTMLInputElement | HTMLSelectElement>(`${FORM} [name="${name}"]`);

/** The detail this step waits for, while it is not filled in; a list with nothing to choose from does not hold anyone. */
export function missingDetail(id: TourStepId): Detail | null {
  if (!isDetail(id)) return null;
  const input = control(id);
  if (!input || input.disabled) return null;
  const value = input.value.trim();
  if (id === "phone") return (input as HTMLInputElement).readOnly || isCompleteSaudiPhone(value) ? null : id;
  if (id === "idNumber") return isValidIdNumber(value.replace(/\s/g, "")) ? null : id;
  return value ? null : id;
}

/** The registered number is shown and cannot be changed. */
export const isPhoneFixed = () => (control("phone") as HTMLInputElement | null)?.readOnly === true;

export type ProfileView =
  /** Another step fits what the form shows now. */
  | Readonly<{ kind: "go"; step: TourStepId }>
  /** The form's own "Previous" has to be pressed first. */
  | Readonly<{ kind: "previous"; control: HTMLElement | null }>
  /** The form cannot be sent as it is: all of it is opened to the person, with the reason. */
  | Readonly<{ kind: "problem"; reason: "refused" | "blocked"; target: HTMLElement | null }>
  | Readonly<{ kind: "busy" }>
  | Readonly<{ kind: "step" }>;

export function profileView(id: TourStepId, direction: 1 | -1): ProfileView {
  const previous = seen(".profile-step-actions .btn.secondary");
  const send = seen(".profile-step-actions .btn.primary") as HTMLButtonElement | null;
  if (send?.getAttribute("aria-busy") === "true") return { kind: "busy" };

  if (previous && FIRST_PART.includes(id)) {
    if (direction === -1) return { kind: "previous", control: previous };
    return { kind: "go", step: SECOND_PART.find((step) => missingDetail(step)) ?? "finish" };
  }
  if (!previous && SECOND_PART.includes(id)) return { kind: "go", step: FIRST_PART.find((step) => missingDetail(step)) ?? "next" };

  if (id === "next" || id === "finish") {
    // The form marks one missing detail at a time.
    const asked = DETAILS.find((name) => control(name)?.closest(".field")?.classList.contains("is-missing"));
    if (asked) return { kind: "go", step: asked };
    if (seen("#profile-error")) return { kind: "problem", reason: "refused", target: seen(FORM) };
    if (send?.disabled) return { kind: "problem", reason: "blocked", target: seen(FORM) };
  }
  return { kind: "step" };
}
