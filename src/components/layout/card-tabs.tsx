"use client";

import { useState } from "react";

/**
 * Tabs for a section or card with a large amount of detail, on phones and tablets (design system: cards.md, Tab groups).
 * Put `{...tabs.containerProps}` on the container and `data-card-group="1" | "2" | …` (at most 4) on its children;
 * children without a group always show. Place `{tabs.control}` above the container, or, in a
 * `.table-scroll.table-cards` row, `{tabs.cell}` right after the title cell. On desktop every child shows.
 */
export function useCardTabs(label: string, tabs: readonly string[]) {
  const [active, setActive] = useState(1);
  const buttons = tabs.map((tab, index) => (
    <button key={tab} type="button" aria-pressed={active === index + 1} onClick={() => setActive(index + 1)}>{tab}</button>
  ));
  return {
    containerProps: { "data-card-tab": String(active) },
    control: <div className="segmented fill card-tabs" role="group" aria-label={label}>{buttons}</div>,
    cell: (
      <td className="cell-tabs">
        <div className="segmented fill" role="group" aria-label={label}>{buttons}</div>
      </td>
    ),
  };
}
