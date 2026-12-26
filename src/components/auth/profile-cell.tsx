import type { ReactNode } from "react";

const ICONS = { person: "▣", briefcase: "▣", calendar: "▦", mail: "✉", phone: "⌕", globe: "◎", pin: "⌖", role: "▤", id: "▭" } as const;
export type ProfileCellIcon = keyof typeof ICONS;

/** One detail of the profile card: its value, or, while editing, its control in the same place. `note`: beside the label (being saved, saved). */
export function ProfileCell({ icon, label, htmlFor, note, children }: Readonly<{ icon: ProfileCellIcon; label: string; htmlFor?: string; note?: ReactNode; children: ReactNode }>) {
  return (
    <div>
      <span className="account-profile-icon" aria-hidden="true">{ICONS[icon]}</span>
      <dt>{htmlFor ? <label htmlFor={htmlFor}>{label}</label> : label}{note}</dt>
      <dd>{children}</dd>
    </div>
  );
}
