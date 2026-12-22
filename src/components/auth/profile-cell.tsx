import type { ReactNode } from "react";

const ICONS = { person: "▣", briefcase: "▣", calendar: "▦", mail: "✉", phone: "⌕", globe: "◎", pin: "⌖", role: "▤", id: "▭" } as const;
export type ProfileCellIcon = keyof typeof ICONS;

/** One detail of the profile card: its value, or, while editing, its control in the same place. */
export function ProfileCell({ icon, label, htmlFor, children }: Readonly<{ icon: ProfileCellIcon; label: string; htmlFor?: string; children: ReactNode }>) {
  return (
    <div>
      <span className="account-profile-icon" aria-hidden="true">{ICONS[icon]}</span>
      <dt>{htmlFor ? <label htmlFor={htmlFor}>{label}</label> : label}</dt>
      <dd>{children}</dd>
    </div>
  );
}
