import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import ts from "typescript";

/**
 * A page never refreshes by itself over something being filled in (`page-idle.ts`, user report 2026-12-26). It knows
 * a field by its form or dialog, or by `data-fills` / `data-unsaved` around it. A new field outside all of them fails
 * here: wrap it, or list it below when losing its value costs nothing.
 */
const FIELDS = new Set(["input", "textarea", "select", "StarRatingInput", "PlateInput", "TaskPhotoField", "MultiSelect", "InvoiceInput", "DescriptionComposer", "DestinationMap", "ReadingFields", "ReadingRuleFields", "HoursFields"]);
const HOLDERS = new Set(["form", "dialog", "FleetModal"]);
const MARKS = ["data-fills", "data-unsaved"];

/** Searches, filters, and choices saved the moment they are made. */
const NOTHING_TO_LOSE = [
  "admin/branch-detail-workspace BranchDetailWorkspace", "admin/branch-directory BranchDirectory", "admin/communications-workspace CommunicationsWorkspace",
  "admin/gps-tracking-workspace GpsTrackingWorkspace", "admin/reports-month-bar ReportsMonthBar", "admin/vault-workspace VaultWorkspace",
  "applications/drivers-directory DriversDirectory", "dashboard/admin-dashboard-filters AdminDashboardFilters", "excellence/excellence-board ExcellenceBoard",
  "fleet/cards-workspace CardsWorkspace", "fleet/icon-select IconSelect", "fleet/my-trips-workspace MyTripsWorkspace", "fleet/workshops-workspace WorkshopsWorkspace",
  "followup/followup-dashboard FollowupDashboard", "followup/vehicles-workspace VehiclesWorkspace", "followup/worker-review WorkerDirectory",
  "i18n/account-language-card AccountLanguageCard", "i18n/header-locale-switcher HeaderLocaleSwitcher", "i18n/locale-switcher LocaleSwitcher", "inventory/inventory-workspace InventoryWorkspace",
  "layout/dashboard-header DashboardHeader", "layout/global-search SearchField", "people/profile-picture-field ProfilePictureField",
  "supervisor/supervisor-dashboard SupervisorDashboard", "support/support-workspace SupportWorkspace", "support/support-workspace TicketDetail",
  "tour/tour-opening TourOpening", "wallet/accounts-review-workspace AccountsReviewWorkspace",
];
/** Parts drawn only inside a form or dialog of another component. */
const INSIDE_A_FORM = [
  "auth/account-profile-form AccountProfileForm", "auth/birth-date-select BirthDateSelect", "auth/id-number-scanner IdNumberScanner", "auth/password-input PasswordInput", "availability/work-shifts-card HoursFields",
  "communications/forward-dialog ForwardForm", "communications/group-dialogs PeoplePicker", "communications/group-dialogs CreateGroupForm", "communications/group-dialogs MembersPanel",
  "communications/group-dialogs EditForm", "communications/location-dialog LocationPicker", "driver/driver-start-trip DestinationPickerBody", "driver/place-search PlaceSearch", "excellence/branch-evaluation-card BranchEvaluationCard",
  "excellence/reading-rule-fields ReadingRuleFields", "excellence/task-type-image-field TaskTypeImageField", "fleet/form-layout LocalizedNameFields", "fleet/multi-select MultiSelect", "fleet/plate-input PlateInput",
  "support/support-workspace ImagePicker", "wallet/invoice-input InvoiceInput", "worker/reading-fields ReadingFields",
  "worker/task-photos usePhotoPicker", "worker/voice-recorder DescriptionComposer",
];
const allowed = new Set([...NOTHING_TO_LOSE, ...INSIDE_A_FORM]);

function outside(name: string, source: string): string[] {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = new Set<string>();
  const marked = (element: ts.JsxOpeningLikeElement) => element.attributes.properties.some((item) => item.name !== undefined && MARKS.includes(item.name.getText()));
  const visit = (node: ts.Node, held: boolean, owner: string) => {
    if (ts.isFunctionDeclaration(node) && node.name) owner = node.name.text;
    if (ts.isJsxElement(node) && (HOLDERS.has(node.openingElement.tagName.getText()) || marked(node.openingElement))) held = true;
    // A text box standing alone is followed by itself.
    if ((ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && FIELDS.has(node.tagName.getText()) && !held && !marked(node)
      && !(node.tagName.getText() === "textarea" && !allowed.has(`${name} ${owner}`)) && !/type="hidden"/.test(node.getText())) found.add(`${name} ${owner}`);
    ts.forEachChild(node, (child) => visit(child, held, owner));
  };
  visit(file, false, "?");
  return [...found];
}

const root = path.join("src", "components");
const all = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".tsx"))
  .flatMap((file) => outside(file.split(path.sep).join("/").replace(/\.tsx$/, ""), readFileSync(path.join(root, file), "utf8")));

test("a field outside a form is recognised", () => {
  assert.deepEqual(outside("a", "function A() { return <div><input /></div>; }"), ["a A"]);
  assert.deepEqual(outside("a", "function A() { return <form><input /></form>; }"), []);
  assert.deepEqual(outside("a", "function A() { return <li data-unsaved={x}><input /></li>; }"), []);
});

test("every field of the app is known to the check that holds refreshes back", () => {
  assert.deepEqual(all.filter((field) => !allowed.has(field)), []);
});

test("the lists name only fields that exist", () => {
  assert.deepEqual([...allowed].filter((field) => !all.includes(field)), []);
});

/**
 * Whole-page loads the app starts (2026-12-29). Each one was checked: pressed by the person, held back by `pageIdle`, or
 * on a page with nothing to fill in. A new one belongs behind `refreshPage`; list it here only when it is one of those.
 */
const FULL_LOADS = [
  "auth/auth-session-listener.tsx", // the session ended: nothing can be saved any more
  "auth/registration-device-watcher.tsx", // the waiting page of a registration, without fields
  "i18n/save-locale.ts", // the language was chosen
  "layout/app-shell.tsx", // leaving the view of another account
  "layout/page-refresh.ts", // the guard itself
  "layout/page-status.tsx", // the page already failed
  "layout/shared-parts.ts", // maintenance: only while nothing is filled in
  "support/support-workspace.tsx", // "Try again"
  "terms/terms-gate-page.tsx", // the agreement was given: the page it stood in place of opens
  "terms/terms-gate.tsx", // newer terms, or signed out: the window cannot be answered as it is
  "view-as/account-switch.tsx", // opening the view of another account
];

test("no other part of the app loads the whole page again", () => {
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => /\.tsx?$/.test(file) && !/\.test\./.test(file));
  const loads = files.filter((file) => /\blocation\.(?:reload|assign|replace)\(|\blocation(?:\.href)? = /.test(readFileSync(path.join(root, file), "utf8")));
  assert.deepEqual(loads.map((file) => file.split(path.sep).join("/")).sort(), FULL_LOADS);
});
