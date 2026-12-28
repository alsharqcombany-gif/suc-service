import type { KnownTable, TableGroupKey } from "@/features/developer/tables";
import type { Locale } from "@/i18n/config";

/** The words of the Developer's "Data tables" page. */
export type TablesMessages = Readonly<{
  description: string;
  searchTables: string;
  searchTablesHint: string;
  search: string;
  clear: string;
  all: string;
  withData: string;
  noTables: string;
  loadError: string;
  figures: Readonly<Record<"tables" | "withData" | "rows" | "size", string>>;
  /** `{count}`: how many rows. */
  rows: string;
  aboutRows: string;
  emptyTable: string;
  allTables: string;
  readOnly: string;
  searchRows: string;
  searchRowsHint: string;
  noMatch: string;
  open: string;
  details: string;
  /** `{column}` */
  sortBy: string;
  hidden: string;
  secretNote: string;
  privateNote: string;
  yes: string;
  no: string;
  recordMissing: string;
  recordMissingHint: string;
  groups: Readonly<Record<TableGroupKey | "other", string>>;
  tables: Readonly<Record<KnownTable, string>>;
  /** Names of the columns many tables share; the others show their technical name alone. */
  columns: Readonly<Record<string, string>>;
}>;

const loaders: Readonly<Record<Locale, () => Promise<TablesMessages>>> = {
  ar: () => import("./ar").then(({ tables }) => tables),
  en: () => import("./en").then(({ tables }) => tables),
  hi: () => import("./hi").then(({ tables }) => tables),
  ur: () => import("./ur").then(({ tables }) => tables),
};

/** Apart from the other dictionaries: only this page needs them. */
export function loadTablesMessages(locale: Locale): Promise<TablesMessages> {
  return loaders[locale]();
}
