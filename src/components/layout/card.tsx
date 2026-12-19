import type { HTMLAttributes, ReactNode, Ref } from "react";

/**
 * The one card of the system (user request 2026-12-19: "a change to one card must reach every similar card").
 * Every titled region (`.panel`) is rendered by `Card`, or by `TabbedCard` when it holds tabs, so a card's look and
 * behaviour are set here and in the CSS for its kind (globals.css › "Cards"), never on one page.
 *
 * Kinds (`data-card`), each a rule for every card of that kind:
 * - `list`: rows, tables, feeds and short facts. A fixed maximum height (`--suc-panel-max`); the content scrolls
 *   inside under a pinned header, so "Load more" or a long list never changes the card's shape. The default.
 * - `page`: the one full-width register a page exists for (e.g. all maintenance cards). It grows with the page,
 *   which is what scrolls.
 * - `content`: charts, maps, forms and media, which must not be cut off. Natural height.
 */
export type CardKind = "list" | "page" | "content";

export type CardHeadProps = Readonly<{
  /** Card title; omit for a card without a header. */
  title?: ReactNode;
  /** The line under the title. */
  description?: ReactNode;
  /** Announces description changes (e.g. "Showing 12"). */
  descriptionLive?: boolean;
  /** id of the title, for `aria-labelledby`. */
  titleId?: string;
  /** h2 by default; h3 for a card inside a section that has its own h2. */
  heading?: "h2" | "h3";
  /** The shorter header for detail pages (66px instead of 80px). */
  compact?: boolean;
  /** Controls at the end of the header (buttons, links, filters, tabs). */
  actions?: ReactNode;
  /** Extra classes for the header, only for page-specific layout of its contents. */
  headClassName?: string;
  /** Content before the title in the header (e.g. an icon tile or avatar). */
  lead?: ReactNode;
  /** A small line under the description inside the title block (e.g. a result count). */
  titleMeta?: ReactNode;
}>;

export type CardProps = CardHeadProps & Readonly<{
  as?: "section" | "article" | "aside" | "div";
  kind?: CardKind;
  /** Spans every column of the page grid. */
  span?: boolean;
  /** Extra classes, only for page-specific layout of the card's contents; never for size or scroll (use `kind`). */
  className?: string;
  children?: ReactNode;
  ref?: Ref<HTMLElement>;
}> & Omit<HTMLAttributes<HTMLElement>, "title" | "className" | "children">;

export function cardClass(span: boolean | undefined, className: string | undefined) {
  return ["panel", span ? "span-all" : "", className ?? ""].filter(Boolean).join(" ");
}

/** The card header: title and description, then the actions at the end. */
export function CardHead({ title, description, descriptionLive, titleId, heading = "h2", compact, actions, headClassName, lead, titleMeta }: CardHeadProps) {
  if (title === undefined && !actions && !lead) return null;
  const Heading = heading;
  return (
    <header className={["panel-head", compact ? "compact" : "", headClassName ?? ""].filter(Boolean).join(" ")}>
      {lead}
      {title !== undefined ? (
        <div className="panel-title">
          <Heading id={titleId}>{title}</Heading>
          {description !== undefined && description !== null && description !== "" ? <p aria-live={descriptionLive ? "polite" : undefined}>{description}</p> : null}
          {titleMeta}
        </div>
      ) : null}
      {actions}
    </header>
  );
}

export function Card({ as: Tag = "section", kind = "list", span, className, children, title, description, descriptionLive, titleId, heading, compact, actions, headClassName, lead, titleMeta, ref, ...rest }: CardProps) {
  return (
    <Tag {...rest} ref={ref as never} className={cardClass(span, className)} data-card={kind}>
      <CardHead {...{ title, description, descriptionLive, titleId, heading, compact, actions, headClassName, lead, titleMeta }} />
      {children}
    </Tag>
  );
}
