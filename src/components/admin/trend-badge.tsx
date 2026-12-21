import { fill } from "@/components/fleet/format";
import type { Messages } from "@/i18n/types";

type Props = Readonly<{
  reports: Messages["adminDashboardReports"];
  /** The change in percentage points: its sign picks the arrow and the colour. */
  change: number;
  /** The formatted change, e.g. "+6%": shown on hover and read by screen readers only. */
  text: string;
  title?: string;
  className?: string;
}>;

/** A change as a bare arrow, green up or red down, without number or pill (user request 2026-12-21). No change, no arrow. */
export function TrendBadge({ reports, change, text, title, className = "" }: Props) {
  if (change === 0) return null;
  const up = change > 0;
  const label = fill(up ? reports.trendUp : reports.trendDown, { change: text });
  return (
    <span className={`trend-arrow ${up ? "tone-success" : "tone-danger"} ${className}`} role="img" aria-label={label} title={title ? `${label} · ${title}` : label}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d={up ? "M12 20V4M5 11l7-7 7 7" : "M12 4v16M5 13l7 7 7-7"} />
      </svg>
    </span>
  );
}
