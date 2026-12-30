import { TOUR_FORMS, type RoleTourStep } from "@/features/tour/steps";
import { isDrawerLayout } from "./tour-store";

/** What the tour reads from, and presses on, the page under it: its own controls, found by their markup. */

export type Box = Readonly<{ top: number; left: number; right: number; bottom: number }>;

const find = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector);

/** Some wrappers have no box of their own (`display: contents`): theirs is the one around what they hold. */
function outline(element: Element): Box {
  const own = element.getBoundingClientRect();
  if (own.width || own.height || !element.children.length || getComputedStyle(element).display !== "contents") return own;
  return [...element.children].map((child) => child.getBoundingClientRect() as Box)
    .reduce((all, one) => ({ top: Math.min(all.top, one.top), left: Math.min(all.left, one.left), right: Math.max(all.right, one.right), bottom: Math.max(all.bottom, one.bottom) }));
}

/** On screen in a way a person can see: not in a closed drawer, a hidden part or a layout meant for another width. */
export function isSeen(element: Element): boolean {
  const { top, left, right, bottom } = outline(element);
  if (right <= left || bottom <= top || right <= 0 || left >= document.documentElement.clientWidth) return false;
  if (getComputedStyle(element).display === "contents") return [...element.children].some(isSeen);
  return typeof element.checkVisibility !== "function" || element.checkVisibility({ visibilityProperty: true });
}

/** The first of the listed controls that can be seen, in the order they are listed. */
export function seen(selector: string): HTMLElement | null {
  // A comma inside `:has(…)` is not used by the steps, so the list can be split at commas.
  for (const one of selector.split(/,\s*/)) {
    for (const element of document.querySelectorAll<HTMLElement>(one)) if (isSeen(element)) return element;
  }
  return null;
}

/** The lists a control opens (a drop-down, the card-scan menu) belong to it. */
export function boxOf(element: Element): Box & Readonly<{ listOpen: boolean }> {
  const first = outline(element);
  const box = { top: first.top, left: first.left, right: first.right, bottom: first.bottom, listOpen: false };
  for (const list of element.querySelectorAll(".task-combo-list, [role=\"menu\"]")) {
    if (!isSeen(list)) continue;
    const { top, left, right, bottom } = list.getBoundingClientRect();
    Object.assign(box, { top: Math.min(box.top, top), left: Math.min(box.left, left), right: Math.max(box.right, right), bottom: Math.max(box.bottom, bottom), listOpen: true });
  }
  return box;
}

/** The app's own dialog that was opened last. */
export function appDialog(): HTMLDialogElement | null {
  return [...document.querySelectorAll<HTMLDialogElement>("dialog[open]:not(.tour)")].at(-1) ?? null;
}

/**
 * Brings the page into the state a step needs, one press at a time: `press` presses a control (the caller spaces the
 * presses out). true once there is nothing left to open or close.
 */
export function prepareScreen(step: RoleTourStep, press: (control: HTMLElement | null, how?: (control: HTMLElement) => void) => void): boolean {
  const form = step.open && step.open !== "menu" && step.open !== "account" ? TOUR_FORMS[step.open] : null;
  if (form) {
    if (!seen(form.ready)) {
      press(seen(form.button));
      return false;
    }
  } else {
    // Not the example task's own: those come and go with the step.
    const dialog = [...document.querySelectorAll<HTMLDialogElement>("dialog[open]:not(.tour)")].findLast((one) => !one.closest(".tour-practice"));
    if (dialog) {
      // The dialog's own way out (Escape), so it closes as it would for a person.
      press(dialog, (control) => control.dispatchEvent(new Event("cancel", { cancelable: true })));
      return false;
    }
    const ticket = seen(".support-new-form .form-actions .btn.secondary");
    if (ticket) {
      press(ticket);
      return false;
    }
  }

  const drawer = isDrawerLayout();
  const drawerOpen = find(".mobile-sidebar-open") !== null;
  if (step.open === "menu" ? drawer && !drawerOpen : drawerOpen) {
    press(find(step.open === "menu" ? ".mobile-menu-button" : ".sidebar-close"));
    return false;
  }
  if (!drawer && (step.open === "menu" || step.open === "account") && find(".sidebar-closed")) {
    press(find(".sidebar-toggle"));
    return false;
  }

  const accountButton = seen(".mobile-topbar-avatar, .sidebar-profile-link");
  if (accountButton && (accountButton.getAttribute("aria-expanded") === "true") !== (step.open === "account")) {
    press(accountButton);
    return false;
  }
  return true;
}

/** Skipped or closed in the middle: the form or menu the tour opened does not stay behind, ready to be sent. */
export function closeOpened(step: RoleTourStep) {
  if (step.open) prepareScreen({ ...step, open: undefined }, (control, how = (target) => target.click()) => { if (control) how(control); });
}

const EDGE = 12;
/** Enough of a long control to see what it is. */
const LEGIBLE = 80;
const GAP = 14;
const PHONE_WIDTH = 640;

/** The part of the window that is not under a keyboard. */
export function visibleArea(): Box {
  const viewport = window.visualViewport;
  const right = document.documentElement.clientWidth;
  // A page the person zoomed also has a small visual viewport.
  if (!viewport || viewport.scale > 1.05) return { top: 0, left: 0, right, bottom: window.innerHeight };
  return { top: viewport.offsetTop, left: 0, right, bottom: Math.min(window.innerHeight, viewport.offsetTop + viewport.height) };
}

/** Where the card goes: beside the control without covering it, or as little of it as possible. `covers`: it could not be avoided. */
export function placeCard(card: Readonly<{ width: number; height: number }>, target: Box | null, area: Box, rtl: boolean): Readonly<{ top: number; left: number; covers: boolean }> {
  const { width, height } = card;
  const middle = (area.right - width) / 2;
  const low = area.bottom - height - EDGE;
  if (!target) return { top: Math.max(area.top + EDGE, area.top + (area.bottom - area.top - height) / 2), left: middle, covers: false };
  const high = area.top + EDGE;

  if (area.right > PHONE_WIDTH) {
    const clampX = (left: number) => Math.min(Math.max(EDGE, left), area.right - width - EDGE);
    const clampY = (top: number) => Math.min(Math.max(high, top), low);
    const along = clampX(rtl ? target.right - width : target.left);
    const beside = clampY(target.top);
    const before = { top: beside, left: target.left - GAP - width };
    const after = { top: beside, left: target.right + GAP };
    const places = [
      { top: target.bottom + GAP, left: along },
      { top: target.top - GAP - height, left: along },
      ...(rtl ? [before, after] : [after, before]),
    ];
    const free = places.find(({ top, left }) => top >= high && top <= low && left >= EDGE && left + width <= area.right - EDGE);
    if (free) return { ...free, covers: false };
  }
  // Phones, and controls that fill the window: at whichever end covers less.
  const coveredLow = Math.max(0, target.bottom - low);
  const coveredHigh = Math.max(0, high + height - target.top);
  // Of something long, the beginning is what has to stay in sight.
  const atEnd = coveredLow <= coveredHigh || (coveredHigh > 0 && target.top + LEGIBLE <= low);
  return { top: Math.max(area.top, atEnd ? low : high), left: middle, covers: Math.min(coveredLow, coveredHigh) > 0 };
}

/** Moves the page so the control is in view with room left for the card. */
export function bringIntoView(element: HTMLElement, card: Readonly<{ width: number; height: number }>) {
  if (element.closest("#app-sidebar, .mobile-topbar, .profile-menu")) return element.scrollIntoView({ block: "nearest" });
  const area = visibleArea();
  const box = element.getBoundingClientRect();
  const { top, bottom } = box;
  const bar = document.querySelector(".mobile-topbar");
  const start = area.top + EDGE + (bar && isSeen(bar) ? bar.getBoundingClientRect().height : 0);
  // A window with no room above or below a control in its middle is used as a phone is: control first, card under it.
  const wide = area.right > PHONE_WIDTH;
  if (wide && top >= start && bottom <= area.bottom - EDGE && !placeCard(card, box, area, false).covers) return;
  const phone = !wide || area.bottom - area.top < bottom - top + (card.height + GAP + EDGE) * 2;
  const end = area.bottom - EDGE - (phone ? card.height + GAP : 0);
  if (top >= start && bottom <= end) return;
  const fits = bottom - top <= end - start;
  const { scrollMarginTop } = element.style;
  element.style.scrollMarginTop = `${Math.round(phone || !fits ? start - area.top + 4 : 0)}px`;
  element.scrollIntoView({ block: phone || !fits ? "start" : "center", behavior: "instant" });
  element.style.scrollMarginTop = scrollMarginTop;
}
