import type { ReactNode } from "react";
import type { TaskType } from "@/features/work/model";

const svg = { viewBox: "0 0 24 24", "aria-hidden": true, fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round" } as const;
const car = <><path d="M4 15l1.6-4.6A2 2 0 0 1 7.5 9h9a2 2 0 0 1 1.9 1.4L20 15v4h-2.5" /><path d="M4 15v4h2.5M6.5 19h11" /><circle cx="7.5" cy="16" r=".6" /><circle cx="16.5" cy="16" r=".6" /><path d="M4 15h16" /></>;

/** An icon for each built-in task type (Task and evaluation management mockup, 2026-12-19); added types share one. */
const ICONS: Readonly<Record<string, ReactNode>> = {
  standard_wash: <svg {...svg}>{car}<path d="M9 3.5v1.5M12 2.5V5M15 3.5V5" /></svg>,
  deep_wash: <svg {...svg}>{car}<path d="M6 3.5v3M4.5 5h3M18 3v3M16.5 4.5h3" /></svg>,
  vehicle_pickup: <svg {...svg}><path d="M2.5 15l1.4-4A2 2 0 0 1 5.8 9.6h7.4a2 2 0 0 1 1.9 1.4l.6 1.8" /><path d="M2.5 15v3.5h2.2M2.5 15h11M4.7 18.5h7.5" /><circle cx="18.5" cy="12" r="2.5" /><path d="M18.5 14.5V20M18.5 17.5h1.5" /></svg>,
  vehicle_delivery: <svg {...svg}><path d="M2.5 15l1.4-4A2 2 0 0 1 5.8 9.6h7.4a2 2 0 0 1 1.9 1.4l1.2 4v3.5h-2" /><path d="M2.5 15v3.5h2.2M4.7 18.5h7.5M2.5 15h14" /><circle cx="18.5" cy="17.5" r="3.5" /><path d="m17 17.5 1.1 1.1 2-2.2" /></svg>,
  vehicle_transfer: <svg {...svg}><path d="M2 16V8h9v8M11 11h5l4 3v2" /><path d="M2 16h18" /><circle cx="6" cy="18" r="1.8" /><circle cx="16" cy="18" r="1.8" /><path d="M4.5 12.5 9 10" /></svg>,
  refueling: <svg {...svg}><path d="M5 21V5a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v16M3.5 21h13M7 7h6" /><path d="M15 10h1.5a1.5 1.5 0 0 1 1.5 1.5V17a1.5 1.5 0 0 0 3 0V8l-2.5-2.5" /></svg>,
  other: <svg {...svg}><circle cx="6" cy="12" r="1.4" /><circle cx="12" cy="12" r="1.4" /><circle cx="18" cy="12" r="1.4" /></svg>,
};
const ADDED = <svg {...svg}><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4h6v3H9zM9 12l2 2 4-4" /></svg>;

export function taskTypeIcon(key: TaskType): ReactNode {
  return ICONS[key] ?? ADDED;
}

export const MetaIcons = {
  photos: <svg {...svg}><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.2" /></svg>,
  readings: <svg {...svg}><path d="M4.5 18a9 9 0 1 1 15 0" /><path d="m12 14 4-4.5" /><circle cx="12" cy="14" r="1.2" /></svg>,
  time: <svg {...svg}><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></svg>,
  branch: <svg {...svg}><path d="M4 21V5h10v16M14 9h6v12M3 21h18M7 8.5h1M10 8.5h1M7 12h1M10 12h1M7 15.5h1M10 15.5h1M17 12.5h.5M17 16h.5" /></svg>,
  rating: <svg {...svg}><path d="m12 3.5 2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.9l-5.2 2.7 1-5.8L3.5 9.7l5.9-.9z" /></svg>,
  period: <svg {...svg}><rect x="3.5" y="5" width="17" height="15" rx="2" /><path d="M3.5 9.5h17M8 3v4M16 3v4" /></svg>,
  method: <svg {...svg}><path d="M4 6h10M4 12h16M4 18h7" /><circle cx="17" cy="6" r="2" /><circle cx="14" cy="18" r="2" /></svg>,
} as const;
