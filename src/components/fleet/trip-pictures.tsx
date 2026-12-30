import type { ReactNode } from "react";
import type { OfferedTripPurpose } from "@/features/trips/model";

/**
 * Coloured drawings of the trip's reasons and places, for people who do not read (user requests 2026-12-30: the line
 * icons, then drawings with many small things, were hard to understand). One sentence for all: a place, our blue car and
 * one large arrow. The arrow into the place is "take it there", out of it "bring it back". The client wears orange, a
 * workshop has a large wrench. Nothing smaller than what is still seen on a phone. Decorative: the tile has its name under it.
 */
const INK = "var(--suc-color-text)";
const BLUE = "var(--suc-color-accent)";
const NAVY = "var(--suc-color-brand)";
const PALE = "var(--suc-color-accent-soft)";
const LINE = "var(--suc-color-border)";
const [ORANGE, GREEN, RED, SKIN, STEEL, WATER] = ["#f59e0b", "#16a34a", "#dc2626", "#f2c29b", "#94a3b8", "#0ea5e9"];
/** What stands on the ground stands at this height. */
const GROUND = 64;

const Scene = ({ children }: Readonly<{ children: ReactNode }>) => (
  <svg viewBox="0 0 120 70" aria-hidden="true" focusable="false"><path d="M3 64.500h114" stroke={LINE} strokeWidth="3" strokeLinecap="round" />{children}</svg>
);

/** `x`: its left edge. It looks to the left unless `right`. */
const Car = ({ x, size = 0.58, right }: Readonly<{ x: number; size?: number; right?: boolean }>) => (
  <g transform={`translate(${right ? x - 8 * size : x + 112 * size} ${GROUND - 55.5 * size}) scale(${right ? size : -size} ${size})`}>
    <path d="M8 46V33c0-2.600 1.800-4.800 4.300-5.400L29 24l14-12.500A10 10 0 0 1 49.700 9H74a12 12 0 0 1 8.700 3.700L93 24l13 2.800a7.500 7.500 0 0 1 6 7.300V44a3 3 0 0 1-3 3H9a1 1 0 0 1-1-1Z" fill={BLUE} />
    <path d="M36 25 47.600 14.800A6 6 0 0 1 51.600 13.300H60V25H36Zm28-11.700h9.600a7.500 7.500 0 0 1 5.500 2.400L87.600 25H64V13.300Z" fill={PALE} />
    <path d="M105 30h7v6h-5a2 2 0 0 1-2-2v-4Z" fill="#fde68a" /><path d="M8 31h6v6H8z" fill="#f59e9e" />
    <circle cx="31" cy="46" r="9.500" fill={INK} /><circle cx="31" cy="46" r="4" fill={LINE} /><circle cx="89" cy="46" r="9.500" fill={INK} /><circle cx="89" cy="46" r="4" fill={LINE} />
  </g>
);

/** The client: head, orange shirt and legs. `x`: the middle. */
const Person = ({ x }: Readonly<{ x: number }>) => (
  <g transform={`translate(${x} 0)`}>
    <path d="M-6 44v17M6 44v17" stroke={INK} strokeWidth="9" strokeLinecap="round" />
    <path d="M-16 35a11 11 0 0 1 11-11H5a11 11 0 0 1 11 11v14h-32z" fill={ORANGE} />
    <circle cy="11.500" r="11" fill={SKIN} /><path d="M-11.500 12a11.500 11.500 0 0 1 23 0c-4-1.500-6-4-6.500-6-4 3.500-11 5-16.500 6z" fill="#3f2d23" />
  </g>
);

/** Over the car, from `x` to `to`, whichever way that is. */
const Arrow = ({ x, to, color }: Readonly<{ x: number; to: number; color: string }>) => {
  const way = to > x ? 1 : -1;
  return <path d={`M${x} 11H${to - way * 17}V2L${to} 17L${to - way * 17} 32V23H${x}z`} fill={color} stroke={color} strokeWidth="2.500" strokeLinejoin="round" />;
};

/** `x`, `y`: the middle. */
const Wrench = ({ x, y, size = 1, color = "#fff" }: Readonly<{ x: number; y: number; size?: number; color?: string }>) => (
  <path transform={`translate(${x} ${y}) scale(${size}) translate(-12 -12)`} fill={color}
    d="M14.700 6.300a1 1 0 0 0 0 1.400l1.600 1.600a1 1 0 0 0 1.400 0l3.770-3.770a6 6 0 0 1-7.940 7.940l-6.910 6.910a2.120 2.120 0 0 1-3-3l6.910-6.910a6 6 0 0 1 7.940-7.940z" />
);
/** A building with windows and a door, 34 wide. `x`: its left edge. */
const Building = ({ x }: Readonly<{ x: number }>) => (
  <g transform={`translate(${x} 0)`}>
    <path d="M2 16h30v48H2z" fill={BLUE} /><path d="M0 11h34v8H0z" fill={NAVY} />
    <path d="M7 24h7v7H7zM20 24h7v7h-7zM7 36h7v7H7zM20 36h7v7h-7z" fill="#fde68a" /><path d="M11 49h12v15H11z" fill={PALE} />
  </g>
);

/** A garage with a large wrench in its open door, 50 wide. */
const Garage = ({ x }: Readonly<{ x: number }>) => (
  <g transform={`translate(${x} 0)`}>
    <path d="M3 20h44v44H3z" fill={STEEL} /><path d="M25 1 0 16v8h50v-8z" fill={NAVY} />
    <path d="M7 28h36v36H7z" fill={INK} /><Wrench x={25} y={46} size={1.55} color="#fbbf24" />
  </g>
);

export const BranchPicture = () => <Scene><path d="M77 36h24v28H77z" fill={LINE} /><path d="M82 42h5v5h-5zM91 42h5v5h-5zM82 52h5v5h-5zM91 52h5v5h-5z" fill={BLUE} /><g transform="translate(-3 0)"><Building x={43} /></g></Scene>;

/** A company workshop is a garage; an outside one is a shop with a striped awning. */
export const WorkshopPicture = ({ internal }: Readonly<{ internal: boolean }>) => internal
  ? <Scene><Garage x={35} /></Scene>
  : (
    <Scene>
      <path d="M34 18h52v46H34z" fill={STEEL} /><path d="M40 26h40v38H40z" fill={INK} /><Wrench x={60} y={45.5} size={1.55} color="#fbbf24" />
      <path d="M32 10h56l4 16H28z" fill="#fde68a" /><path d="M32 10h11.200l-2.400 16H28zM54.400 10h11.200l.8 16H53.600zM76.800 10H88l4 16H79.200z" fill={ORANGE} />
    </Scene>
  );

/** A place on the left (up to 48 wide), our car beside it and the arrow over the car: into the place, or `back` from it. */
const Move = ({ back, children }: Readonly<{ back?: boolean; children: ReactNode }>) => (
  <Scene>{children}<Car x={55} size={0.6} right={back} />{back ? <Arrow x={57} to={116} color={ORANGE} /> : <Arrow x={116} to={57} color={GREEN} />}</Scene>
);

const PURPOSES: Readonly<Record<OfferedTripPurpose, ReactNode>> = {
  client_delivery: <Move><Person x={26} /></Move>,
  client_pickup: <Move back><Person x={26} /></Move>,
  to_workshop: <Move><Garage x={1} /></Move>,
  from_workshop: <Move back><Garage x={1} /></Move>,
  // A petrol pump, and the car under large drops of water.
  fuel_wash: (
    <Scene>
      <path d="M36 28h3a4 4 0 0 1 4 4v17a4 4 0 0 0 8 0V24l-7-8" fill="none" stroke={INK} strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M2 9a6 6 0 0 1 6-6h22a6 6 0 0 1 6 6v55H2z" fill={RED} /><path d="M8 10h22v15H8z" fill="#fff" /><path d="M19 31s-8 9-8 15a8 8 0 0 0 16 0c0-6-8-15-8-15z" fill="#fde68a" />
      <Car x={56} size={0.58} />
      <path d="M68 11s-6 8-6 12.500a6 6 0 0 0 12 0C74 19 68 11 68 11zM87 3s-6 8-6 12.500a6 6 0 0 0 12 0C93 11 87 3 87 3zM106 11s-6 8-6 12.500a6 6 0 0 0 12 0c0-4.500-6-12.500-6-12.500z" fill={WATER} />
    </Scene>
  ),
  // A paper taken to an office.
  errand: (
    <Scene>
      <g transform="translate(1 -3.200) scale(1.250 1.050)"><Building x={2} /></g>
      <path d="M62 36h34l13 11v17H62z" fill="#fff" stroke={INK} strokeWidth="3" strokeLinejoin="round" /><path d="M70 46h20M70 55h30" stroke={BLUE} strokeWidth="4" strokeLinecap="round" />
      <Arrow x={114} to={55} color={GREEN} />
    </Scene>
  ),
  // Said in the driver's own words: the microphone of the box that opens under it.
  other: (
    <svg viewBox="0 0 120 70" aria-hidden="true" focusable="false">
      <circle cx="60" cy="35" r="33" fill={NAVY} /><rect x="51" y="13" width="18" height="29" rx="9" fill="#fff" /><path d="M43 33a17 17 0 0 0 34 0M60 50v7M51 57h18" fill="none" stroke="#fff" strokeWidth="4.500" strokeLinecap="round" />
    </svg>
  ),
};

export const purposePicture = (purpose: OfferedTripPurpose): ReactNode => PURPOSES[purpose];

/** The counter in front of the driver, its long number framed: that is the number to write (user request 2026-12-30). */
export const OdometerPicture = () => (
  <svg viewBox="0 0 120 90" aria-hidden="true" focusable="false">
    <path d="M4 86V60a56 56 0 0 1 112 0v26z" fill={NAVY} />
    <path d="M20 54a40 40 0 0 1 80 0" fill="none" stroke={PALE} strokeWidth="6" strokeDasharray="4 8.560" />
    <path d="M60 52 80 26" stroke={ORANGE} strokeWidth="5" strokeLinecap="round" /><circle cx="60" cy="52" r="6" fill={ORANGE} />
    <rect x="16" y="60" width="88" height="24" rx="5" fill="#fff" stroke={ORANGE} strokeWidth="4" />
    <text x="60" y="78.500" textAnchor="middle" direction="ltr" fontSize="18" fontWeight="800" letterSpacing="2" fill={INK}>45200</text>
  </svg>
);
