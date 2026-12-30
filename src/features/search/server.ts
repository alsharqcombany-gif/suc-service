import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { taskHref, tripHref, walletEntryHref } from "@/components/admin/feed-item-href";
import { loadAccounts, type DirectoryAccount } from "@/features/auth/account-directory";
import { accountLabel } from "@/features/auth/display-name";
import { hasPermission, resolveEffectiveRole, travelerRolesFor } from "@/features/auth/permissions";
import { serverBranchId, type CurrentUser } from "@/features/auth/session";
import { ASSIGNABLE_ROLES } from "@/features/assignments/model";
import { isCommunicationContactRole } from "@/features/communications/model";
import { ownOrSupervised, SCOPE_VEHICLE, scopeConditions, withScope } from "@/features/maintenance/scope";
import { loadScope, type Actor } from "@/features/maintenance/server";
import { cardCode, type Stage } from "@/features/maintenance/model";
import { isInternalEmail } from "@/features/registration/model";
import { supportActorOf } from "@/features/support/server";
import { transactionCode } from "@/features/vault/model";
import { entryCode } from "@/features/wallet/model";
import { originalsMatching } from "@/features/translation/server";
import type { Locale } from "@/i18n/config";
import type { TaskType, TaskTypeNames } from "@/features/work/model";
import type { SystemRoleKey } from "@/lib/roles";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { likePattern, matchesText, parseRecordCode, plateLettersPattern, plateMatches, plateQuery, searchKindsFor, SEARCH_PER_KIND, type RecordCode, type SearchItem, type SearchKind, type SearchResults } from "./model";

/**
 * Global search reads. Read only. The caller authorizes the request; `searchKindsFor` decides which kinds the
 * role searches, and each reader below limits its kind to what the role's own pages show (the same scope
 * helpers), so a result never names a record the reader could not already open. Never searched: message
 * texts, ID numbers, and (for the Admin) the Supervisors' inventory.
 */

type Reader = CurrentUser & { role: SystemRoleKey };
type DbError = { code?: string } | null;

class SearchStoreError extends Error {
  constructor(kind: string, code: string | undefined) {
    super(`search ${kind} failed (${code ?? "unknown"})`);
    this.name = "SearchStoreError";
  }
}

function reportSearchError(kind: SearchKind, error: unknown) {
  // Never the query: it may be a person's name.
  console.error(JSON.stringify({ level: "error", source: `search:${kind}`, errorName: error instanceof Error ? error.name : "unknown", message: error instanceof Error ? error.message.slice(0, 200) : undefined }));
}

/** One more than shown tells whether others match. */
const READ = SEARCH_PER_KIND + 1;
/** Most people or vehicles a text may stand for when it is looked up in other records. */
const LINKED_MAX = 50;
/** As on the assignee's dashboard: completed tasks leave it after 30 days. */
const OWN_TASK_DAYS = 30;

/** Kinds read at the same time for one search. */
const SEARCH_CONCURRENCY = 3;

const DIRECTORY_MS = 30_000;
let directoryCache: { at: number; accounts: Promise<DirectoryAccount[]> } | null = null;

/** The account directory, kept briefly so typing a name does not read it once per letter. */
function directory(client: SupabaseClient): Promise<DirectoryAccount[]> {
  if (!directoryCache || Date.now() - directoryCache.at > DIRECTORY_MS) {
    const accounts = loadAccounts(client);
    directoryCache = { at: Date.now(), accounts };
    accounts.catch(() => { directoryCache = null; });
  }
  return directoryCache.accounts;
}

type Context = Readonly<{
  user: Reader;
  client: SupabaseClient;
  query: string;
  pattern: string;
  /** Originals whose translation in the reader's language matches. */
  texts: readonly string[];
  code: RecordCode | null;
  /** Accounts whose name matches, to find their records. Used only inside a kind's own scope. */
  people: () => Promise<string[]>;
  /** Vehicles whose plate or description matches, to find their records. Used only inside a kind's own scope. */
  vehicles: () => Promise<string[]>;
  names: (ids: readonly (string | null)[]) => Promise<Map<string, string>>;
}>;

function once<T>(read: () => Promise<T>): () => Promise<T> {
  let value: Promise<T> | null = null;
  return () => (value ??= read());
}

function rowsOf<T>(kind: string, result: { data: unknown; error: DbError }): T[] {
  if (result.error) throw new SearchStoreError(kind, result.error.code);
  return (result.data ?? []) as T[];
}

const like = (column: string, pattern: string) => `${column}.ilike."${pattern}"`;
/** Longest original, and most characters of originals, one condition may carry: they travel in the request's address. */
const ORIGINAL_MAX = 80;
const ORIGINALS_MAX = 500;
/** Records are also found by what the reader sees: a text whose translation matches (`texts`, their originals). */
const typed = (column: string, { pattern, texts }: Readonly<{ pattern: string; texts: readonly string[] }>) =>
  [like(column, pattern), ...(texts.length > 0 ? [`${column}.in.(${texts.map((text) => `"${text.replace(/[\\"]/g, "\\$&")}"`).join(",")})`] : [])];

async function translatedAs(locale: Locale, pattern: string): Promise<string[]> {
  let room = ORIGINALS_MAX;
  return (await originalsMatching(locale, pattern)).filter((text) => text.length <= ORIGINAL_MAX && (room -= text.length) >= 0);
}
const anyOf = (column: string, ids: readonly string[]) => (ids.length > 0 ? [`${column}.in.(${ids.join(",")})`] : []);
const details = (...parts: (string | null | undefined)[]) => parts.filter((part): part is string => Boolean(part?.trim()));

type VehicleRow = { id: string; plate_number: string; description: string | null; branch_id: string; supervisor_id: string | null; branch: { name: string } | null };
const VEHICLE_COLUMNS = "id,plate_number,description,branch_id,supervisor_id,branch:branches(name)";

/** Vehicles by plate (any spelling, digits or letters first) or description, and by `supervisors` when given. */
async function findVehicles(client: SupabaseClient, query: string, texts: readonly string[], supervisors: readonly string[], limit: number): Promise<VehicleRow[]> {
  const plate = plateQuery(query);
  const base = () => client.from("vehicles").select(VEHICLE_COLUMNS).order("plate_number").order("id");
  const [byPlate, byText] = await Promise.all([
    plate ? (() => {
      let read = base();
      if (plate.digits) read = read.ilike("plate_number", `%${plate.digits}%`);
      // Stored letters may be spaced ("د م ر"): anything between them, then checked exactly below.
      if (plate.letters) read = read.ilike("plate_number", plateLettersPattern(plate.letters));
      return read.limit(200);
    })() : Promise.resolve({ data: [], error: null }),
    base().or([...typed("description", { pattern: likePattern(query), texts }), ...anyOf("supervisor_id", supervisors)].join(",")).limit(limit),
  ]);
  const found = new Map<string, VehicleRow>();
  for (const row of rowsOf<VehicleRow>("vehicles", byPlate)) if (plate && plateMatches(row.plate_number, plate)) found.set(row.id, row);
  for (const row of rowsOf<VehicleRow>("vehicles", byText)) found.set(row.id, row);
  return [...found.values()].slice(0, limit);
}

function roleOf(account: DirectoryAccount): SystemRoleKey | null {
  return resolveEffectiveRole(account, process.env.DEVELOPER_EMAIL);
}

async function branchNames(client: SupabaseClient, ids: readonly (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return new Map();
  return new Map(rowsOf<{ id: string; name: string }>("branches", await client.from("branches").select("id,name").in("id", wanted)).map((row) => [row.id, row.name]));
}

/** Where a person opens: their profile where the reader has one, else the conversation with them. */
function personHref(reader: SystemRoleKey, person: Readonly<{ id: string; role: SystemRoleKey | null }>): string {
  if (reader === "applications" && person.role === "driver") return `/drivers/${person.id}`;
  if (reader === "followup" && person.role === "worker") return `/worker-evaluation/${person.id}`;
  return `/communications?contact=${person.id}`;
}

type Finder = (context: Context) => Promise<SearchItem[]>;

/** Admin and Developer: every account. Everyone else: only the people they can already message (the database decides). */
const findPeople: Finder = async ({ user, client, query }) => {
  if (user.role === "admin" || user.role === "developer") {
    const matches = (await directory(client)).filter((account) => roleOf(account) !== null && matchesText(query, [
      accountLabel(account), String(account.app_metadata.username ?? ""), isInternalEmail(account.email) ? null : account.email,
    ])).slice(0, READ);
    const branches = await branchNames(client, matches.map((account) => serverBranchId(account.app_metadata)));
    return matches.map((account) => {
      const role = roleOf(account);
      const branchId = serverBranchId(account.app_metadata);
      const username = typeof account.app_metadata.username === "string" ? account.app_metadata.username : null;
      const onTeam = branchId !== null && branches.has(branchId) && ASSIGNABLE_ROLES.some((key) => key === role);
      return {
        kind: "person", id: account.id, title: accountLabel(account), role,
        details: details(branchId ? branches.get(branchId) : null),
        href: user.role === "developer" ? `/users?q=${encodeURIComponent(username ?? accountLabel(account))}`
          : onTeam ? `/branches/${branchId}/team/${account.id}`
          : account.id === user.id ? "/account/profile" : `/communications?contact=${account.id}`,
      };
    });
  }
  // Read with the reader's own session; while viewing another account that session is the viewer's, so nothing.
  if (user.viewedBy) return [];
  const contacts = await (await createSupabaseServerClient()).rpc("admin_communication_contacts");
  const rows = rowsOf<{ id: string; full_name: string | null; username: string | null; role: string | null }>("contacts", contacts);
  return rows.filter((row) => isCommunicationContactRole(row.role) && matchesText(query, [row.full_name, row.username])).slice(0, READ).map((row) => {
    const role = row.role as SystemRoleKey;
    return { kind: "person", id: row.id, title: row.full_name ?? row.username, role, details: [], href: personHref(user.role, { id: row.id, role }) };
  });
};

const findBranches: Finder = async ({ client, pattern, texts }) => {
  const rows = rowsOf<{ id: string; name: string }>("branch", await client.from("branches").select("id,name").or(typed("name", { pattern, texts }).join(",")).order("name").limit(READ));
  return rows.map((row) => ({ kind: "branch", id: row.id, title: row.name, details: [], href: `/branches?branch=${row.id}` }));
};

const findFleet: Finder = async ({ user, client, query, texts, people, names }) => {
  const rows = await findVehicles(client, query, texts, await people(), READ);
  const supervisors = await names(rows.map((row) => row.supervisor_id));
  return rows.map((row) => ({
    kind: "vehicle", id: row.id, title: row.plate_number,
    details: details(row.description, row.branch?.name, row.supervisor_id ? supervisors.get(row.supervisor_id) : null),
    href: hasPermission(user.role, "branches:manage") ? `/branches/${row.branch_id}/vehicles/${row.id}` : `/vehicles/${row.id}`,
  }));
};

const findCards: Finder = async ({ user, client, pattern, texts, code, vehicles }) => {
  const everyBranch = hasPermission(user.role, "branches:manage") || hasPermission(user.role, "fleet:view");
  const actor: Actor = { id: user.id, unrestricted: everyBranch };
  const [scope, vehicleIds, centers] = await Promise.all([
    loadScope(client, actor).then((value) => scopeConditions(value)),
    vehicles(),
    client.from("maintenance_centers").select("id").or(typed("name", { pattern, texts }).join(",")).limit(LINKED_MAX),
  ]);
  if (scope === null) return [];
  const centerIds = rowsOf<{ id: string }>("cardCenters", centers).map((row) => row.id);
  let read = client.from("maintenance_cards").select(`id,card_number,title,stage,vehicle:vehicles(plate_number),branch:branches(name),${SCOPE_VEHICLE}`)
    .or([...typed("title", { pattern, texts }), ...(code ? [`card_number.eq.${code.number}`] : []), ...anyOf("vehicle_id", vehicleIds), ...anyOf("maintenance_center_id", centerIds)].join(","));
  if (scope !== "all") read = withScope(read, scope);
  type Row = { id: string; card_number: number; title: string; stage: Stage; vehicle: { plate_number: string } | null; branch: { name: string } | null };
  const rows = rowsOf<Row>("card", await read.order("updated_at", { ascending: false }).limit(READ));
  return rows.map((row) => ({
    kind: "card", id: row.id, title: [cardCode(Number(row.card_number)), row.vehicle?.plate_number].filter(Boolean).join(" · "), stage: row.stage,
    details: details(row.title, everyBranch ? row.branch?.name : null),
    href: everyBranch ? `/cards/${row.id}` : `/maintenance-cards/${row.id}`,
  }));
};

const findWorkshops: Finder = async ({ user, client, pattern, texts }) => {
  const rows = rowsOf<{ id: string; name: string; address: string | null }>("workshop", await client.from("maintenance_centers").select("id,name,address")
    .or([...typed("name", { pattern, texts }), ...typed("address", { pattern, texts }), like("contact_name", pattern)].join(",")).order("name").limit(READ));
  const base = hasPermission(user.role, "fleet:view") ? "/maintenance-centers" : "/workshops";
  return rows.map((row) => ({ kind: "workshop", id: row.id, title: row.name, details: details(row.address), href: `${base}/${row.id}` }));
};

const findTrips: Finder = async ({ user, client, pattern, texts, code, people, vehicles, names }) => {
  const monitors = hasPermission(user.role, "tracking:manage");
  const travelers = travelerRolesFor(user.role);
  if (monitors && travelers.length === 0) return [];
  // A Supervisor's page also lists the trips of the vehicles they supervise; Workers and Drivers only their own.
  const supervises = !monitors && hasPermission(user.role, "maintenance:manage");
  const [vehicleIds, peopleIds, supervised] = await Promise.all([
    vehicles(), monitors || supervises ? people() : [], supervises ? loadScope(client, { id: user.id, unrestricted: false }) : ("none" as const),
  ]);
  let read = client.from("trips").select(`id,trip_number,driver_id,origin,destination,ended_at,vehicle:vehicles!vehicle_id(plate_number),${SCOPE_VEHICLE}`)
    .not("started_at", "is", null)
    .or([...typed("destination", { pattern, texts }), ...typed("origin", { pattern, texts }), ...(code ? [`trip_number.eq.${code.number}`] : []), ...anyOf("vehicle_id", vehicleIds), ...anyOf("driver_id", peopleIds)].join(","));
  if (monitors) read = read.in("traveler_role", [...travelers]);
  else if (supervised !== "all") read = withScope(read, ownOrSupervised(user.id, supervised));
  // The Worker's trips are among their tasks on "My work" (2026-12-30).
  const amongTasks = hasPermission(user.role, "work:submit");
  type Row = { id: string; trip_number: number | null; driver_id: string; origin: string | null; destination: string | null; ended_at: string | null; vehicle: { plate_number: string } | null };
  const rows = rowsOf<Row>("trip", await read.order("started_at", { ascending: false }).limit(READ));
  const travelerNames = monitors || supervises ? await names(rows.map((row) => row.driver_id)) : new Map<string, string>();
  return rows.map((row) => {
    const label = row.trip_number === null ? null : `TR-${row.trip_number}`;
    return {
      kind: "trip", id: row.id, title: [label, row.vehicle?.plate_number].filter(Boolean).join(" · ") || null,
      details: details(travelerNames.get(row.driver_id), row.destination),
      href: monitors ? tripHref(row.driver_id, row.id, row.ended_at !== null) : amongTasks ? `/work?trip=${row.id}` : label ? `/trips?q=${label}` : "/trips",
    };
  });
};

const findTasks: Finder = async ({ user, client, pattern, texts, people, vehicles, names }) => {
  const assigns = hasPermission(user.role, "tasks:assign");
  const [vehicleIds, peopleIds] = await Promise.all([vehicles(), assigns ? people() : []]);
  let read = client.from("assigned_tasks").select("id,branch_id,task_type,task_type_names,description,assignee_id,branch:branches(name),vehicle:vehicles(plate_number)")
    .or([...typed("description", { pattern, texts }), ...anyOf("vehicle_id", vehicleIds), ...anyOf("assignee_id", peopleIds)].join(","));
  if (!assigns) {
    const since = new Date(Date.now() - OWN_TASK_DAYS * 86_400_000).toISOString();
    read = read.or(`assignee_id.eq.${user.id},backup_id.eq.${user.id}`).or(`status.neq.completed,completed_at.gte."${since}"`);
  }
  type Row = { id: string; branch_id: string; task_type: TaskType | null; task_type_names: TaskTypeNames | null; description: string; assignee_id: string; branch: { name: string } | null; vehicle: { plate_number: string } | null };
  const rows = rowsOf<Row>("task", await read.order("created_at", { ascending: false }).limit(READ));
  const assignees = assigns ? await names(rows.map((row) => row.assignee_id)) : new Map<string, string>();
  return rows.map((row) => ({
    kind: "task", id: row.id, title: row.description || null, taskType: row.task_type, taskTypeNames: row.task_type_names,
    details: details(assignees.get(row.assignee_id), row.vehicle?.plate_number, assigns ? row.branch?.name : null),
    href: assigns ? `/branches?branch=${row.branch_id}&task=${row.id}` : taskHref(row.id),
  }));
};

const findOwnWork: Finder = async ({ user, client, pattern, texts, vehicles }) => {
  type Row = { id: string; title: string | null; task_type: TaskType | null; task_type_names: TaskTypeNames | null; vehicle: { plate_number: string } | null };
  const rows = rowsOf<Row>("work", await client.from("worker_work_reports").select("id,title,task_type,task_type_names,vehicle:vehicles(plate_number)")
    .eq("worker_id", user.id).or([...typed("title", { pattern, texts }), ...typed("notes", { pattern, texts }), ...anyOf("vehicle_id", await vehicles())].join(","))
    .order("created_at", { ascending: false }).limit(READ));
  return rows.map((row) => ({
    kind: "work", id: row.id, title: row.title, taskType: row.task_type, taskTypeNames: row.task_type_names,
    details: details(row.vehicle?.plate_number), href: `/work?work=${row.id}`,
  }));
};

const findVault: Finder = async ({ client, pattern, texts, code, people }) => {
  type Row = { id: string; number: number; kind: string; occurred_on: string; source: string; purpose: string };
  const rows = rowsOf<Row>("vault", await client.from("vault_transactions").select("id,number,kind,occurred_on,source,purpose")
    .or([...typed("source", { pattern, texts }), ...typed("purpose", { pattern, texts }), like("reference", pattern), ...(code ? [`number.eq.${code.number}`] : []), ...anyOf("recipient_user_id", await people())].join(","))
    .order("number", { ascending: false }).limit(READ));
  return rows.map((row) => ({
    kind: "vault", id: row.id, title: transactionCode(Number(row.number)), details: details(row.purpose, row.source),
    href: `/vault?kind=${encodeURIComponent(row.kind)}&month=${row.occurred_on.slice(0, 7)}&tx=${row.id}`,
  }));
};

const findWallet: Finder = async ({ user, client, pattern, texts, code, people, names }) => {
  const reviews = hasPermission(user.role, "wallet:review");
  let read = client.from("supervisor_wallet_entries").select("id,number,user_id,occurred_at,counterparty,description")
    .or([like("counterparty", pattern), ...typed("description", { pattern, texts }), like("bank_reference", pattern), ...(code ? [`number.eq.${code.number}`] : []), ...anyOf("user_id", reviews ? await people() : [])].join(","));
  if (!reviews) read = read.eq("user_id", user.id);
  type Row = { id: string; number: number; user_id: string; occurred_at: string; counterparty: string | null; description: string | null };
  const rows = rowsOf<Row>("wallet", await read.order("number", { ascending: false }).limit(READ));
  const owners = reviews ? await names(rows.map((row) => row.user_id)) : new Map<string, string>();
  return rows.map((row) => {
    // The list opens on the entry's own person and month (Riyadh time), so the entry is on it.
    const month = new Date(Date.parse(row.occurred_at) + 3 * 3_600_000).toISOString().slice(0, 7);
    return {
      kind: "wallet", id: row.id, title: entryCode(Number(row.number)), details: details(owners.get(row.user_id), row.description, row.counterparty),
      href: reviews ? `${walletEntryHref(row.id, "admin")}&supervisor=${row.user_id}&month=${month}` : `/bank-account?entry=${row.id}`,
    };
  });
};

const findParts: Finder = async ({ user, client, pattern, texts }) => {
  if (!user.branchId) return [];
  const rows = rowsOf<{ id: string; name: string; part_number: string | null }>("part", await client.from("inventory_items").select("id,name,part_number")
    .eq("branch_id", user.branchId).or([...typed("name", { pattern, texts }), like("part_number", pattern)].join(",")).order("name").limit(READ));
  return rows.map((row) => ({ kind: "part", id: row.id, title: row.name, details: details(row.part_number), href: `/inventory?item=${row.id}` }));
};

const findTickets: Finder = async ({ user, client, pattern, texts, code }) => {
  const actor = supportActorOf(user);
  let read = client.from("support_tickets").select("id,ticket_number,subject")
    .or([...typed("subject", { pattern, texts }), ...typed("description", { pattern, texts }), ...(code ? [`ticket_number.eq.${code.number}`] : [])].join(","));
  if (!actor.manage) read = read.eq("created_by", actor.id);
  const rows = rowsOf<{ id: string; ticket_number: number; subject: string }>("ticket", await read.order("updated_at", { ascending: false }).limit(READ));
  return rows.map((row) => ({ kind: "ticket", id: row.id, title: row.subject, details: [`#${row.ticket_number}`], href: `/support?ticket=${row.id}` }));
};

const FINDERS: Readonly<Record<SearchKind, Finder>> = {
  person: findPeople, branch: findBranches, vehicle: findFleet, card: findCards, workshop: findWorkshops, trip: findTrips,
  task: findTasks, work: findOwnWork, vault: findVault, wallet: findWallet, part: findParts, ticket: findTickets,
};

/** Searches every kind of the reader's role together; a kind that fails is reported and the others still answer. */
export async function runSearch(user: Reader, query: string, locale: Locale): Promise<SearchResults> {
  const client = createSupabaseAdminClient();
  const code = parseRecordCode(query);
  const people = once(async () => (await directory(client)).filter((account) => matchesText(query, [accountLabel(account)])).slice(0, LINKED_MAX).map((account) => account.id));
  const pattern = likePattern(query);
  const texts = await translatedAs(locale, pattern);
  const context: Context = {
    user, client, query, pattern, texts, code, people,
    // By supervisor too ("plate or supervisor name"), where the reader sees whose vehicle it is.
    vehicles: once(async () => {
      const supervisors = hasPermission(user.role, "branches:manage") || hasPermission(user.role, "fleet:view") ? await people() : [];
      return (await findVehicles(client, query, texts, supervisors, LINKED_MAX)).map((row) => row.id);
    }),
    names: async (ids) => {
      const wanted = new Set(ids);
      return new Map((await directory(client)).filter((account) => wanted.has(account.id)).map((account) => [account.id, accountLabel(account)]));
    },
  };
  // "MC-12" names a card: only cards are searched (when the role has them).
  const kinds = searchKindsFor(user.role).filter((kind) => !code?.kind || code.kind === kind);
  // A few kinds at a time: a search must not take every database connection from the pages.
  const found: (SearchItem[] | null)[] = kinds.map(() => null);
  let next = 0;
  await Promise.all(Array.from({ length: SEARCH_CONCURRENCY }, async () => {
    while (next < kinds.length) {
      const index = next++;
      found[index] = await FINDERS[kinds[index]](context).catch((error: unknown) => { reportSearchError(kinds[index], error); return null; });
    }
  }));
  return {
    items: found.flatMap((items) => items?.slice(0, SEARCH_PER_KIND) ?? []),
    more: kinds.filter((_, index) => (found[index]?.length ?? 0) > SEARCH_PER_KIND),
    failed: kinds.filter((_, index) => found[index] === null),
  };
}
