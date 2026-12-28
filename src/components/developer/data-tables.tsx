import Link from "next/link";
import type { ReactNode } from "react";
import { BackIcon } from "@/components/fleet/modal-icons";
import { fill, formatters } from "@/components/fleet/format";
import { BackLink } from "@/components/layout/back-link";
import { Card } from "@/components/layout/card";
import { DashboardHeader } from "@/components/layout/dashboard-header";
import { LinkRow } from "@/components/layout/link-row";
import { groupTables, isAccount, recordHref, referenceHref, TABLE_PAGE_SIZE, type TableColumn, type TablePage, type TableSummary } from "@/features/developer/tables";
import type { Locale } from "@/i18n/config";
import type { TablesMessages } from "@/i18n/messages/tables";
import type { Messages } from "@/i18n/types";

type CommonProps = Readonly<{ locale: Locale; messages: Messages; copy: TablesMessages }>;
type People = ReadonlyMap<string, string>;

const tableTitle = (name: string, copy: TablesMessages): string => (copy.tables as Readonly<Record<string, string>>)[name] ?? name;
const columnTitle = (name: string, copy: TablesMessages): string => copy.columns[name] ?? name;

function size(bytes: number, locale: Locale): string {
  const [value, unit] = bytes >= 1024 ** 3 ? [bytes / 1024 ** 3, "gigabyte"] : bytes >= 1024 ** 2 ? [bytes / 1024 ** 2, "megabyte"] : [bytes / 1024, "kilobyte"];
  return new Intl.NumberFormat(locale, { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: value < 10 ? 1 : 0 }).format(value);
}

/** Every table by subject, with how many records it holds. */
export function DataTablesList({ locale, messages, copy, tables, search, withData }: CommonProps & { tables: readonly TableSummary[] | null; search: string; withData: boolean }) {
  const number = new Intl.NumberFormat(locale);
  const title = messages.navigation.developerPages.tables;
  const header = <DashboardHeader title={title} description={copy.description} messages={messages} showControls={false} showHeaderImage={false} />;
  if (!tables) return <>{header}<Card kind="content"><div className="empty-state centered developer-empty" role="alert"><strong>{copy.loadError}</strong></div></Card></>;

  const wanted = search.toLocaleLowerCase(locale);
  const shown = tables.filter((table) => (!withData || table.rows > 0) && (!wanted || table.name.includes(wanted.replace(/\s+/g, "_")) || tableTitle(table.name, copy).toLocaleLowerCase(locale).includes(wanted)));
  const filled = tables.filter((table) => table.rows > 0).length;
  const figures = [
    ["tables", number.format(tables.length)],
    ["withData", number.format(filled)],
    ["rows", number.format(tables.reduce((sum, table) => sum + table.rows, 0))],
    ["size", size(tables.reduce((sum, table) => sum + table.bytes, 0), locale)],
  ] as const;
  const link = (data: boolean) => {
    const query = new URLSearchParams({ ...(search ? { q: search } : {}), ...(data ? { data: "1" } : {}) }).toString();
    return query ? `/tables?${query}` : "/tables";
  };

  return <>
    {header}
    <section className="metrics developer-glance" aria-label={title}>
      {figures.map(([key, value]) => (
        <article className="metric" key={key}>
          <div className="metric-head"><span>{copy.figures[key]}</span></div>
          <div className="metric-bottom"><strong className="metric-value"><bdi>{value}</bdi></strong></div>
        </article>
      ))}
    </section>
    <Card kind="content" className="developer-tables-tools">
      <div className="developer-toolbar">
        <form className="developer-toolbar-inline developer-tables-search" action="/tables" method="get" role="search">
          {withData ? <input type="hidden" name="data" value="1" /> : null}
          <label className="field developer-toolbar-search">
            <span className="sr-only">{copy.searchTables}</span>
            <input className="input" type="search" name="q" defaultValue={search} placeholder={copy.searchTablesHint} maxLength={60} autoComplete="off" />
          </label>
          <button className="btn primary sm" type="submit">{copy.search}</button>
          {search ? <Link className="btn secondary sm" href={withData ? "/tables?data=1" : "/tables"}>{copy.clear}</Link> : null}
        </form>
        <nav className="developer-activity-filters" aria-label={title}>
          <Link className={`chip${withData ? "" : " is-active"}`} aria-current={withData ? undefined : "page"} href={link(false)}>{copy.all}</Link>
          <Link className={`chip${withData ? " is-active" : ""}`} aria-current={withData ? "page" : undefined} href={link(true)}>{copy.withData}</Link>
        </nav>
      </div>
    </Card>
    {shown.length === 0 ? <Card kind="content"><div className="empty-state centered developer-empty"><strong>{copy.noTables}</strong></div></Card> : null}
    {groupTables(shown).map(({ group, tables: members }) => (
      <Card key={group} kind="content" className="developer-settings-group" titleId={`developer-tables-${group}`} title={copy.groups[group]} aria-labelledby={`developer-tables-${group}`}>
        <ul className="developer-tables-grid">
          {members.map((table) => (
            <li key={table.name}>
              <Link className={`developer-table-tile${table.rows === 0 ? " is-empty" : ""}`} href={`/tables/${table.name}`} prefetch={false}>
                <strong>{tableTitle(table.name, copy)}</strong>
                <code dir="ltr">{table.name}</code>
                <span>{table.rows === 0 ? copy.emptyTable : fill(table.exact ? copy.rows : copy.aboutRows, { count: number.format(table.rows) })}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    ))}
  </>;
}

const isTime = (type: string) => type.startsWith("timestamp");
const isJson = (type: string) => type === "json" || type === "jsonb";

/** One value as a person reads it: names for accounts and records, dates in Saudi time, yes and no. */
function Value({ column, value, label, people, locale, copy, whole = false }: Readonly<{
  column: TableColumn; value: string | null; label: string | null; people: People; locale: Locale; copy: TablesMessages; whole?: boolean;
}>) {
  if (value === null) return <span className="developer-value-none">—</span>;
  if (column.hidden) return <span className="status xs tone-neutral">{copy.hidden}</span>;
  const id = whole ? value : value.slice(0, 8);
  if (isAccount(column)) {
    const name = people.get(value);
    return name ? <span className="cell-primary" title={value}><bdi>{name}</bdi>{whole ? <small><code dir="ltr">{value}</code></small> : null}</span> : <code dir="ltr" title={value}>{id}</code>;
  }
  const href = referenceHref(column, value);
  if (href) {
    const text = label ? <bdi>{label}</bdi> : <code dir="ltr">{column.type === "uuid" ? id : value}</code>;
    return <span className="cell-primary"><Link className="text-link" href={href} prefetch={false} title={value}>{text}</Link>{whole && label ? <small><code dir="ltr">{value}</code></small> : null}</span>;
  }
  if (column.type === "uuid") return <code dir="ltr" title={value}>{id}</code>;
  if (column.type === "boolean") return value === "true" ? copy.yes : copy.no;
  // An open-ended time ("-infinity") is not a date.
  if ((isTime(column.type) || column.type === "date") && !Number.isNaN(Date.parse(value))) {
    const text = column.type === "date" ? new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(value)) : formatters(locale).dateTime(value);
    return <time dateTime={value}>{text}</time>;
  }
  if (isJson(column.type) || column.type.endsWith("[]")) {
    if (!whole) return <code className="developer-value-cut" dir="ltr">{value}</code>;
    return <pre className="developer-value-json" dir="ltr">{pretty(value)}</pre>;
  }
  if (/^(smallint|integer|bigint|numeric|real|double precision|time)/.test(column.type)) return <bdi dir="ltr">{value}</bdi>;
  return <bdi className={whole ? "developer-value-text" : "developer-value-cut"}>{value === "" ? "—" : value}</bdi>;
}

function pretty(value: string): string {
  try {
    return JSON.stringify(JSON.parse(value), null, 2);
  } catch {
    return value;
  }
}

/** Why some values are not shown; nothing when all are. */
function HiddenNotes({ columns, copy }: Readonly<{ columns: readonly TableColumn[]; copy: TablesMessages }>) {
  const secret = columns.some((column) => column.hidden === "secret");
  const personal = columns.some((column) => column.hidden === "private");
  if (!secret && !personal) return null;
  return <p className="notice tone-info developer-tables-note">{[secret ? copy.secretNote : null, personal ? copy.privateNote : null].filter(Boolean).join(" ")}</p>;
}

function TableHeader({ name, detail, messages, copy }: Readonly<{ name: string; detail: string; messages: Messages; copy: TablesMessages }>) {
  return <DashboardHeader title={tableTitle(name, copy)} description={detail} messages={messages} showControls={false} showHeaderImage={false} />;
}

/** One table: its records, newest first, with a search and a sort on every column. */
export function DataTable({ locale, messages, copy, name, page, people, pageNumber, search, sort, descending }: CommonProps & {
  name: string;
  /** Null: the table could not be read. */
  page: TablePage | null;
  people: People;
  pageNumber: number;
  search: string;
  sort: string | null;
  descending: boolean;
}) {
  const shared = messages.developerPage;
  const number = new Intl.NumberFormat(locale);
  const pages = page ? Math.max(1, Math.ceil(page.total / TABLE_PAGE_SIZE)) : 1;
  const link = (change: Readonly<{ page?: number; sort?: string | null; descending?: boolean }>) => {
    const next = { sort, descending, page: 1, ...change };
    const query = new URLSearchParams();
    if (search) query.set("q", search);
    if (next.sort) query.set("sort", next.sort);
    if (!next.descending) query.set("dir", "asc");
    if (next.page > 1) query.set("page", String(next.page));
    const text = query.toString();
    return text ? `/tables/${name}?${text}` : `/tables/${name}`;
  };
  const pagination = page && (pageNumber > 1 || pages > 1) ? (
    <nav className="developer-pagination" aria-label={tableTitle(name, copy)}>
      <span>{fill(shared.console.pageOf, { page: number.format(pageNumber), pages: number.format(pages) })}</span>
      <div>
        {pageNumber > 1 ? <Link className="btn secondary sm" href={link({ page: Math.min(pageNumber - 1, pages) })}>{shared.previous}</Link> : null}
        {pageNumber < pages ? <Link className="btn secondary sm" href={link({ page: pageNumber + 1 })}>{shared.next}</Link> : null}
      </div>
    </nav>
  ) : null;

  let body: ReactNode;
  if (!page) body = <div className="empty-state centered developer-empty" role="alert"><strong>{copy.loadError}</strong></div>;
  else if (page.rows.length === 0) body = <div className="empty-state centered developer-empty"><strong>{search ? copy.noMatch : copy.emptyTable}</strong></div>;
  else body = (
    <div className="table-scroll table-cards developer-table-wrap"><table className="developer-table developer-data-table">
      <thead><tr>
        <th scope="col">{copy.open}</th>
        {page.columns.map((column) => {
          const title = columnTitle(column.name, copy);
          const sorted = page.sort === column.name;
          const names = <>{title}{title !== column.name ? <small dir="ltr">{column.name}</small> : null}</>;
          return (
            <th scope="col" key={column.name} aria-sort={sorted ? (descending ? "descending" : "ascending") : undefined}>
              {column.hidden || isJson(column.type) ? <span className="developer-column">{names}</span> : (
                <Link className="developer-column" href={link({ sort: column.name, descending: sorted ? !descending : true })} prefetch={false} aria-label={fill(copy.sortBy, { column: title })}>
                  {names}{sorted ? <i aria-hidden="true">{descending ? "↓" : "↑"}</i> : null}
                </Link>
              )}
            </th>
          );
        })}
      </tr></thead>
      <tbody>{page.rows.map((row, index) => {
        const href = recordHref(name, page.columns, row);
        const cells = <>
          <td>{href ? <Link className="text-link" href={href} prefetch={false}>{copy.open}</Link> : "—"}</td>
          {page.columns.map((column, place) => (
            <td key={column.name} data-label={columnTitle(column.name, copy)}>
              <Value column={column} value={row.values[place] ?? null} label={row.labels[place] ?? null} people={people} locale={locale} copy={copy} />
            </td>
          ))}
        </>;
        return href ? <LinkRow key={href} href={href}>{cells}</LinkRow> : <tr key={index}>{cells}</tr>;
      })}</tbody>
    </table></div>
  );

  return <>
    <BackLink className="back-link branch-detail-back" href="/tables" label={copy.allTables} backLabel={messages.common.back}><BackIcon /></BackLink>
    <TableHeader name={name} detail={copy.readOnly} messages={messages} copy={copy} />
    {page ? <HiddenNotes columns={page.columns} copy={copy} /> : null}
    <Card kind="page" className="developer-list-panel" titleId="developer-table-title" title={<code dir="ltr">{name}</code>} aria-labelledby="developer-table-title"
      description={page ? fill(page.exact ? copy.rows : copy.aboutRows, { count: number.format(page.total) }) : undefined}>
      <form className="developer-toolbar" action={`/tables/${name}`} method="get" role="search">
        {sort ? <input type="hidden" name="sort" value={sort} /> : null}
        {descending ? null : <input type="hidden" name="dir" value="asc" />}
        <label className="field developer-toolbar-search">
          <span className="sr-only">{copy.searchRows}</span>
          <input className="input" type="search" name="q" defaultValue={search} placeholder={copy.searchRowsHint} maxLength={100} autoComplete="off" />
        </label>
        <button className="btn primary sm" type="submit">{copy.search}</button>
        {search ? <Link className="btn secondary sm" href={`/tables/${name}`}>{copy.clear}</Link> : null}
      </form>
      {pagination}{body}{pagination}
    </Card>
  </>;
}

/** One record, with every value whole. `page` null: it could not be read; without a row: there is no such record. */
export function DataRecord({ locale, messages, copy, name, page, people }: CommonProps & { name: string; page: TablePage | null; people: People }) {
  const row = page?.rows[0];
  return <>
    <BackLink className="back-link branch-detail-back" href={`/tables/${name}`} label={tableTitle(name, copy)} backLabel={messages.common.back}><BackIcon /></BackLink>
    <TableHeader name={name} detail={copy.readOnly} messages={messages} copy={copy} />
    {page && row ? <HiddenNotes columns={page.columns} copy={copy} /> : null}
    <Card kind="content" titleId="developer-record-title" title={copy.details} description={<code dir="ltr">{name}</code>} aria-labelledby="developer-record-title">
      {!page ? <div className="empty-state centered developer-empty" role="alert"><strong>{copy.loadError}</strong></div>
        : !row ? <div className="empty-state centered developer-empty"><strong>{copy.recordMissing}</strong><p>{copy.recordMissingHint}</p></div>
          : <dl className="developer-record">
            {page.columns.map((column, place) => {
              const title = columnTitle(column.name, copy);
              return (
                <div key={column.name}>
                  <dt>{title}{title !== column.name ? <small dir="ltr">{column.name}</small> : null}</dt>
                  <dd><Value column={column} value={row.values[place] ?? null} label={row.labels[place] ?? null} people={people} locale={locale} copy={copy} whole /></dd>
                </div>
              );
            })}
          </dl>}
    </Card>
  </>;
}
