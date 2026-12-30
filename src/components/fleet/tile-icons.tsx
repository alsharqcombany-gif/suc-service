import type { ReactNode } from "react";
import { BUILTIN_FAULT_TYPES, type BuiltinFaultType, type FaultType } from "@/features/maintenance/fault-types";
import type { Priority, Transport } from "@/features/maintenance/model";

/** Line pictures of the tiles in the maintenance card and trip forms (2026-12-30); the coloured ones are in `trip-pictures.tsx`. Decorative: the tile has its name under it. */
const svg = { viewBox: "0 0 24 24", "aria-hidden": true, fill: "none", stroke: "currentColor", strokeWidth: 1.5, strokeLinecap: "round", strokeLinejoin: "round" } as const;
const car = <><path d="M3 15.500l1.300-3.700A2 2 0 0 1 6.200 10.500h7.600a2 2 0 0 1 1.900 1.300l1.300 3.700V19H3z" /><path d="M3 15.500h14M5.500 19v1.500M14.500 19v1.500" /></>;

const FAULTS: Readonly<Record<BuiltinFaultType, ReactNode>> = {
  periodic: <svg {...svg}><rect x="3.500" y="5" width="17" height="15.500" rx="2" /><path d="M3.500 9.500h17M8 3v4M16 3v4M9 15l2 2 4-4" /></svg>,
  damage: <svg {...svg}><path d="M14.700 6.300a1 1 0 0 0 0 1.400l1.600 1.600a1 1 0 0 0 1.400 0l3.770-3.770a6 6 0 0 1-7.940 7.940l-6.910 6.910a2.120 2.120 0 0 1-3-3l6.910-6.910a6 6 0 0 1 7.940-7.940z" /></svg>,
  accident: <svg {...svg}>{car}<path d="m19 4-1.500 3H21l-2 3.500M14.500 4l.5 2.500M10.500 7 12 8" /></svg>,
};
const OTHER_FAULT = <svg {...svg}><path d="M12 3.500 2.500 20h19z" /><path d="M12 10v4.500M12 17.200h.01" /></svg>;

export function faultPicture(key: FaultType): ReactNode {
  return BUILTIN_FAULT_TYPES.includes(key as BuiltinFaultType) ? FAULTS[key as BuiltinFaultType] : OTHER_FAULT;
}

/** Every kind of workshop. */
export const AllPicture = () => <svg {...svg}><rect x="4" y="4" width="6.500" height="6.500" rx="1.500" /><rect x="13.500" y="4" width="6.500" height="6.500" rx="1.500" /><rect x="4" y="13.500" width="6.500" height="6.500" rx="1.500" /><rect x="13.500" y="13.500" width="6.500" height="6.500" rx="1.500" /></svg>;

const TRANSPORT: Readonly<Record<Transport, ReactNode>> = {
  supervisor: <svg {...svg}><circle cx="12" cy="8" r="4" /><path d="M4 20.500c.8-4.500 4-7 8-7s7.200 2.500 8 7" /></svg>,
  driver: <svg {...svg}><circle cx="12" cy="12" r="8.500" /><circle cx="12" cy="12" r="2" /><path d="M12 14v6.500M10.100 11.400 3.800 9.700M13.900 11.400l6.300-1.700" /></svg>,
  workshop: <svg {...svg}><path d="M2 16.500V7h11v9.500M13 10h4.500l3.500 3.500v3h-2M8.500 16.500h6" /><circle cx="6" cy="17" r="2" /><circle cx="17" cy="17" r="2" /></svg>,
};
export const transportPicture = (transport: Transport): ReactNode => TRANSPORT[transport];

/** One, two or three bars. */
export function PriorityPicture({ priority }: Readonly<{ priority: Priority }>) {
  const bars = { medium: 1, high: 2, urgent: 3 }[priority];
  return <svg {...svg}>{[0, 1, 2].map((at) => <rect key={at} x={4 + at * 6} y={14 - at * 5} width="4" height={6 + at * 5} rx="1" fill={at < bars ? "currentColor" : "none"} />)}</svg>;
}

/** Nothing chosen on purpose: no workshop, no vehicle. */
export const NonePicture = () => <svg {...svg}><circle cx="12" cy="12" r="8.500" /><path d="M8 12h8" /></svg>;
export const MapPicture = () => <svg {...svg}><path d="M12 21s6.500-5.800 6.500-11.300a6.500 6.500 0 0 0-13 0C5.500 15.200 12 21 12 21z" /><circle cx="12" cy="9.700" r="2.300" /></svg>;
