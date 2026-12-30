import type { SystemRoleKey } from "../../lib/roles";

/**
 * The first-use tour (user request 2026-12-28): what is explained to a Worker, a Driver and a Maintenance Supervisor, in
 * order. Each step points at a control the page already has; the words are in `i18n/messages/tour`, under the same id.
 * A role's steps use only pages of its own menu (checked in `tour.test.ts`).
 */
export const TOUR_ROLES = ["worker", "driver", "supervisor"] as const satisfies readonly SystemRoleKey[];
export type TourRole = (typeof TOUR_ROLES)[number];

export function isTourRole(role: string | null | undefined): role is TourRole {
  return TOUR_ROLES.some((item) => item === role);
}

/** On this device: the id of the account that is past the first screen of the tour, while its details are not saved. */
export const TOUR_STARTED_COOKIE = "suc-tour-started";

/**
 * Something that has to be open for the control to be there: the menu (a drawer on phones), the account menu, or a form
 * the tour opens with the page's own button. Nothing is ever filled in or sent by the tour.
 */
export type TourOpen = "menu" | "account" | "task" | "trip" | "card" | "workshop" | "bank" | "part" | "ticket";

/**
 * An example task or trip (named "الشرح") on the real "current task" screen, drawn by the tour itself
 * (`tour-practice.tsx`): the task, one of its forms, the trip, or the form that ends it. Never sent or saved.
 */
export type TourPractice = "task" | "hold" | "fault" | "finish" | "trip" | "tripEnd";

/** `button`: opens it; `ready`: there once it is open. */
export const TOUR_FORMS: Readonly<Record<Exclude<TourOpen, "menu" | "account">, Readonly<{ button: string; ready: string }>>> = {
  task: { button: ".intro-actions .btn.primary", ready: "dialog[open] .task-form" },
  trip: { button: ".intro-actions .btn.primary", ready: "dialog[open] #driver-plate, dialog[open].driver-trip-modal form" },
  card: { button: ".intro-actions .btn.primary", ready: "dialog[open] #fleet-card-tab-info" },
  workshop: { button: ".intro-actions .btn.primary", ready: "dialog[open] input[name=\"contactPhone\"]" },
  bank: { button: ".wallet-connect .btn.primary", ready: "dialog[open] form" },
  part: { button: ".wallet-connect .btn.primary, .intro-actions .btn.primary", ready: "dialog[open] form" },
  ticket: { button: ".intro-actions .btn.primary", ready: ".support-new-form" },
};

export type TourStep<Id extends string = string> = Readonly<{
  id: Id;
  /** Address of the page it is on; null: the first-time details form, which stands alone. */
  page: string | null;
  /** The control pointed at: the first of these that can be seen. None: the words alone, in the middle. */
  target?: string;
  open?: TourOpen;
  /** Explained on the example task instead of the page. */
  practice?: TourPractice;
  /** The person presses the control itself; that is what goes on. */
  press?: true;
  /** Only where the menu is a drawer (phones and tablets). */
  drawerOnly?: true;
  /** Passed over when the control is not there. */
  optional?: true;
}>;

/** One field of the first-time form. */
const field = (name: string) => `.account-profile-form .field:has([name="${name}"])`;
const menuLink = (path: string) => `#app-sidebar .nav a[href="${path}"]`;
const ADD = ".intro-actions .btn.primary";

/** The first screen after the first sign-in, field by field; the same for the three roles. */
const PROFILE_STEPS = [
  { id: "hello", page: null },
  { id: "language", page: null, target: ".auth-toolbar .locale-picker" },
  { id: "picture", page: null, target: ".account-profile-completion-picture" },
  { id: "birthDate", page: null, target: field("birthDate") },
  { id: "phone", page: null, target: field("phone") },
  { id: "next", page: null, target: ".profile-step-actions .btn.primary", press: true },
  { id: "nationality", page: null, target: field("nationality") },
  { id: "idNumber", page: null, target: field("idNumber") },
  { id: "branch", page: null, target: field("branch") },
  { id: "shift", page: null, target: field("shift") },
  { id: "back", page: null, target: ".profile-step-actions .btn.secondary" },
  { id: "finish", page: null, target: ".profile-step-actions .btn.primary", press: true },
] as const satisfies readonly TourStep[];

const START_STEPS = [
  { id: "welcome", page: "/" },
  { id: "menuButton", page: "/", target: ".mobile-menu-button", drawerOnly: true },
  { id: "menu", page: "/", target: "#app-sidebar .nav", open: "menu" },
  { id: "inbox", page: "/", target: ".mobile-topbar-inbox, .intro .intro-icon-group", optional: true },
  { id: "search", page: "/", target: ".mobile-topbar-actions > :first-child, .intro .intro-search", optional: true },
] as const satisfies readonly TourStep[];

const WORKER_STEPS = [
  { id: "workerNumbers", page: "/", target: ".metrics" },
  { id: "assigned", page: "/", target: ".assignment-panel" },
  { id: "accept", page: "/", target: ".assignment-panel" },
  { id: "workerTasks", page: "/", target: ".panel:has(#worker-tasks-title)" },
  { id: "taskAdd", page: "/", target: ADD },
  { id: "taskType", page: "/", target: ".task-step:has(#task-type)", open: "task" },
  { id: "taskVehicle", page: "/", target: ".task-step:has(#task-vehicle), .task-step:has(#task-new-plate)", open: "task" },
  { id: "taskPeople", page: "/", target: ".task-step:has(#task-people)", open: "task" },
  { id: "taskPhotos", page: "/", target: ".task-form .task-drop", open: "task" },
  { id: "taskStart", page: "/", target: ".task-form .task-start", open: "task" },
  { id: "taskCancel", page: "/", target: ".task-form .task-cancel", open: "task" },
  { id: "taskWorking", page: "/", practice: "task", target: ".tour-practice .modal-head" },
  { id: "taskNotes", page: "/", practice: "task", target: ".tour-practice .active-task-card .task-step:has(.composer)" },
  { id: "taskAfter", page: "/", practice: "task", target: ".tour-practice .active-task-card .task-step:has(.task-photos-field)" },
  { id: "taskUrgent", page: "/", practice: "task", target: ".tour-practice .modal-footer .btn.secondary" },
  { id: "taskUrgentForm", page: "/", practice: "hold", target: ".tour-practice dialog[open] .field:has(.composer)" },
  { id: "taskFault", page: "/", practice: "task", target: ".tour-practice .modal-footer .btn.danger" },
  { id: "taskFaultForm", page: "/", practice: "fault", target: ".tour-practice dialog[open] .field:has(.composer)" },
  { id: "taskFinish", page: "/", practice: "task", target: ".tour-practice .modal-footer .btn.primary" },
  { id: "taskFinishForm", page: "/", practice: "finish", target: ".tour-practice dialog[open] .modal-footer .btn.primary" },
  { id: "goWork", page: "/", target: menuLink("/work"), open: "menu" },
  { id: "workList", page: "/work", target: ".workspace main .panel[data-card=\"page\"]" },
  { id: "workReview", page: "/work", target: ".workspace main .panel[data-card=\"page\"]" },
  // The trips are in the same list (2026-12-30).
  { id: "workerTrips", page: "/work", target: ".workspace main .panel[data-card=\"page\"]" },
  { id: "goExcellence", page: "/work", target: menuLink("/excellence"), open: "menu" },
  { id: "excellenceTop", page: "/excellence", target: ".excellence-top" },
  { id: "excellenceDaily", page: "/excellence", target: ".excellence-daily" },
] as const satisfies readonly TourStep[];

const DRIVER_STEPS = [
  { id: "driverNumbers", page: "/", target: ".metrics" },
  { id: "assigned", page: "/", target: ".assignment-panel" },
  { id: "driverAccept", page: "/", target: ".assignment-panel" },
  { id: "driverCurrent", page: "/", target: ".panel:has(#driver-current-title)" },
  { id: "tripAdd", page: "/", target: ADD },
  { id: "tripPlate", page: "/", target: ".driver-trip-modal .field:has(#driver-plate)", open: "trip" },
  { id: "tripPurpose", page: "/", target: ".driver-trip-modal .field:has([name=\"purpose\"])", open: "trip" },
  { id: "tripDestination", page: "/", target: ".driver-trip-modal .field:has(.driver-destination-field)", open: "trip" },
  { id: "tripOdometer", page: "/", target: ".driver-trip-modal .field:has([name=\"odometer\"])", open: "trip" },
  { id: "tripStart", page: "/", target: ".driver-trip-actions .btn.primary", open: "trip" },
  { id: "tripCancel", page: "/", target: ".driver-trip-actions .btn.secondary", open: "trip" },
  { id: "tripAllow", page: "/" },
  { id: "tripRoad", page: "/", practice: "trip", target: ".tour-practice .row-item" },
  { id: "tripEnd", page: "/", practice: "trip", target: ".tour-practice .row-item .btn.primary" },
  { id: "tripEndForm", page: "/", practice: "tripEnd", target: ".tour-practice dialog[open] .field" },
  { id: "goDriverTrips", page: "/", target: menuLink("/trips"), open: "menu" },
  { id: "driverTrips", page: "/trips", target: ".panel:has(#driver-log-title)" },
] as const satisfies readonly TourStep[];

const SUPERVISOR_STEPS = [
  { id: "supervisorNumbers", page: "/", target: ".metrics" },
  { id: "supervisorCards", page: "/", target: "#supervisor-cards" },
  { id: "supervisorAssigned", page: "/", target: ".assignment-panel", optional: true },
  { id: "supervisorAlerts", page: "/", target: "#supervisor-alerts" },
  { id: "supervisorWorkshops", page: "/", target: "#supervisor-workshops" },
  { id: "goCards", page: "/", target: menuLink("/maintenance-cards"), open: "menu" },
  { id: "cardAdd", page: "/maintenance-cards", target: ADD },
  { id: "cardVehicle", page: "/maintenance-cards", target: "dialog[open] .field:has(#card-vehicle), dialog[open] [data-tab=\"info\"] .field", open: "card" },
  { id: "cardDescription", page: "/maintenance-cards", target: "dialog[open] .field:has([name=\"description\"])", open: "card" },
  { id: "cardPhotos", page: "/maintenance-cards", target: "dialog[open] [data-tab=\"info\"] .task-drop, dialog[open] [data-tab=\"info\"] .field:has(input[type=\"file\"])", open: "card" },
  { id: "cardContinue", page: "/maintenance-cards", target: "dialog[open] .modal-footer .btn.primary", open: "card" },
  { id: "cardFault", page: "/maintenance-cards", target: "#fleet-card-tab-fault", open: "card" },
  { id: "cardEstimates", page: "/maintenance-cards", target: "#fleet-card-tab-estimates", open: "card" },
  { id: "cardNumbers", page: "/maintenance-cards", target: ".fleet-stat-grid" },
  { id: "faultReports", page: "/maintenance-cards", target: ".fault-reports", optional: true },
  { id: "cardList", page: "/maintenance-cards", target: ".fleet-register" },
  { id: "cardUpdate", page: "/maintenance-cards", target: ".fleet-register" },
  { id: "cardDriver", page: "/maintenance-cards", target: ".fleet-register" },
  { id: "goWorkshops", page: "/maintenance-cards", target: menuLink("/workshops"), open: "menu" },
  { id: "workshopAdd", page: "/workshops", target: ADD },
  { id: "workshopName", page: "/workshops", target: "dialog[open] .field:has([name=\"name\"])", open: "workshop" },
  { id: "workshopContact", page: "/workshops", target: "dialog[open] .field:has([name=\"contactPhone\"])", open: "workshop" },
  { id: "workshopTechnicians", page: "/workshops", target: "dialog[open] .field:has([name=\"technicians\"])", open: "workshop" },
  { id: "workshopSave", page: "/workshops", target: "dialog[open] .modal-footer .btn.primary", open: "workshop" },
  { id: "workshopList", page: "/workshops", target: ".workspace main .panel[data-card=\"page\"]" },
  { id: "goBank", page: "/workshops", target: menuLink("/bank-account"), open: "menu" },
  { id: "bankLink", page: "/bank-account", target: ".panel:has(.wallet-connect), .fleet-stat-grid" },
  { id: "bankForm", page: "/bank-account", target: "dialog[open] form", open: "bank" },
  { id: "bankInvoice", page: "/bank-account" },
  { id: "goInventory", page: "/bank-account", target: menuLink("/inventory"), open: "menu" },
  { id: "partAdd", page: "/inventory", target: ".wallet-connect .btn.primary, .intro-actions .btn.primary" },
  { id: "partForm", page: "/inventory", target: "dialog[open] form", open: "part" },
  { id: "partMove", page: "/inventory" },
  { id: "goSupervisorTrips", page: "/inventory", target: menuLink("/trips"), open: "menu" },
  { id: "supervisorTripStart", page: "/trips", target: ".panel:has([name=\"destination\"]), .workspace main .panel[data-card=\"content\"]" },
  { id: "supervisorTripFields", page: "/trips", target: "form.fleet-filters:has([name=\"destination\"]), .workspace main .panel[data-card=\"content\"]" },
  { id: "supervisorTripList", page: "/trips", target: ".workspace main .panel:has(.fleet-filters):not(:has([name=\"destination\"]))" },
] as const satisfies readonly TourStep[];

const SHARED_STEPS = [
  { id: "goChat", page: "/", target: menuLink("/communications"), open: "menu" },
  { id: "chatList", page: "/communications", target: ".communications-list-panel" },
  { id: "chatSearch", page: "/communications", target: ".communications-search" },
  { id: "chatWrite", page: "/communications", target: ".communications-thread-panel" },
  { id: "goAlerts", page: "/communications", target: menuLink("/notifications"), open: "menu" },
  { id: "alertSound", page: "/notifications", target: ".alert-sound-toggle, .notification-actions" },
  { id: "alertList", page: "/notifications", target: ".notification-center-panel" },
  { id: "goSupport", page: "/notifications", target: menuLink("/support"), open: "menu" },
  { id: "ticketAdd", page: "/support", target: ADD },
  { id: "ticketSubject", page: "/support", target: ".support-new-form .field:has([name=\"subject\"])", open: "ticket" },
  { id: "ticketDescription", page: "/support", target: ".support-new-form .field:has([name=\"description\"])", open: "ticket" },
  { id: "ticketPhotos", page: "/support", target: ".support-new-form .field:has(input[type=\"file\"])", open: "ticket" },
  { id: "ticketSend", page: "/support", target: ".support-new-form .form-actions .btn.primary", open: "ticket" },
  { id: "account", page: "/support", target: ".mobile-topbar-avatar, .sidebar-profile-link" },
  { id: "accountLanguage", page: "/support", target: ".profile-menu-locale", open: "account" },
  { id: "accountProfile", page: "/support", target: ".profile-menu-item[href=\"/account/profile\"]", open: "account" },
  { id: "profileEdit", page: "/account/profile", target: ".account-profile-edit-button" },
  { id: "signOut", page: "/account/profile", target: ".profile-menu-signout .profile-menu-item", open: "account" },
  { id: "replay", page: "/account/profile", target: ".profile-menu-tour", open: "account" },
  { id: "done", page: "/" },
] as const satisfies readonly TourStep[];

export type TourStepId =
  | (typeof PROFILE_STEPS)[number]["id"]
  | (typeof START_STEPS)[number]["id"]
  | (typeof WORKER_STEPS)[number]["id"]
  | (typeof DRIVER_STEPS)[number]["id"]
  | (typeof SUPERVISOR_STEPS)[number]["id"]
  | (typeof SHARED_STEPS)[number]["id"];

export type RoleTourStep = TourStep<TourStepId>;

/** The shared steps, their first one on the page the role's own steps end on. */
const sharedAfter = (page: string): readonly RoleTourStep[] => SHARED_STEPS.map((step) => (step.id === "goChat" ? { ...step, page } : step));

const ROLE_STEPS: Readonly<Record<TourRole, readonly RoleTourStep[]>> = {
  worker: [...PROFILE_STEPS, ...START_STEPS, ...WORKER_STEPS, ...sharedAfter("/excellence")],
  driver: [...PROFILE_STEPS, ...START_STEPS, ...DRIVER_STEPS, ...sharedAfter("/trips")],
  supervisor: [...PROFILE_STEPS, ...START_STEPS, ...SUPERVISOR_STEPS, ...sharedAfter("/trips")],
};

/** The whole tour of a role, first screen included. */
export function tourSteps(role: TourRole): readonly RoleTourStep[] {
  return ROLE_STEPS[role];
}
