/**
 * Icons of the standard dialog (header tile and footer buttons), drawn like
 * the "إسناد مهمة" dialog: 24px grid, 2px round strokes, currentColor.
 */

const svg = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };

/** Generic header icon. */
export function DialogIcon() { return <svg {...svg}><rect x="4" y="4" width="16" height="16" rx="3" /><path d="M8 9h8M8 13h8M8 17h5" /></svg>; }
export function ClipboardIcon() { return <svg {...svg}><rect x="5" y="4" width="14" height="17" rx="2" /><path d="M9 4V3h6v1M9 4h6v3H9zM9 13l2 2 4-4" /></svg>; }
export function PlusIcon() { return <svg {...svg}><path d="M12 5v14M5 12h14" /></svg>; }
export function EditIcon() { return <svg {...svg}><path d="M4 20h4L19 9l-4-4L4 16z" /><path d="m13.5 6.5 4 4" /></svg>; }
export function TrashIcon() { return <svg {...svg}><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3" /></svg>; }
export function WarningIcon() { return <svg {...svg}><path d="M12 3 2 20h20z" /><path d="M12 10v4M12 17h.01" /></svg>; }
export function EyeIcon() { return <svg {...svg}><path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z" /><circle cx="12" cy="12" r="3" /></svg>; }
export function EyeOffIcon() { return <svg {...svg}><path d="M3 3l18 18M10.6 6.1A9.8 9.8 0 0 1 12 6c5 0 9 6 9 6a16 16 0 0 1-3 3.5M6.6 6.6C4.4 8.1 3 12 3 12s4 6 9 6a8.6 8.6 0 0 0 4.4-1.2" /><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" /></svg>; }
export function KeyIcon() { return <svg {...svg}><circle cx="8" cy="15" r="4.5" /><path d="m11.3 11.7 8.2-8.2M16 7l3 3" /></svg>; }
export function CheckIcon() { return <svg {...svg}><path d="m5 12 5 5L20 7" /></svg>; }
export function SaveIcon() { return <svg {...svg}><path d="M5 3h11l3 3v15H5z" /><path d="M8 3v5h7V3M8 21v-7h8v7" /></svg>; }
export function MegaphoneIcon() { return <svg {...svg}><path d="M4 10v4h3l9 4V6l-9 4H4Z" /><path d="M7 14v5h3v-4M19 9.5a4 4 0 0 1 0 5" /></svg>; }
export function SendIcon() { return <svg {...svg}><path d="m22 2-7 20-4-9-9-4z" /><path d="M22 2 11 13" /></svg>; }
/** "Continue" / next step; points left (forward in the Arabic layout), like the assign dialog. */
export function NextIcon() { return <svg {...svg}><path d="M19 12H5m6 6-6-6 6-6" /></svg>; }
export function CancelIcon() { return <svg {...svg}><circle cx="12" cy="12" r="9" /><path d="m9 9 6 6m0-6-6 6" /></svg>; }
/** A quarter turn to the left, the way the photo turns. */
export function RotateIcon() { return <svg {...svg}><path d="M4 12a8 8 0 1 0 2.4-5.7L4 8.5" /><path d="M4 3.5v5h5" /></svg>; }
export function PlayIcon() { return <svg {...svg}><circle cx="12" cy="12" r="9" /><path d="m10 8 6 4-6 4z" /></svg>; }
export function StopIcon() { return <svg {...svg}><circle cx="12" cy="12" r="9" /><rect x="9" y="9" width="6" height="6" rx="1" /></svg>; }
export function FlagIcon() { return <svg {...svg}><path d="M5 21V4h11l-2 4 2 4H5" /></svg>; }
export function CameraIcon() { return <svg {...svg}><path d="M4 8h3l2-3h6l2 3h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>; }
export function LocationIcon() { return <svg {...svg}><path d="M12 21s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12z" /><circle cx="12" cy="9" r="2.5" /></svg>; }
export function BranchIcon() { return <svg {...svg}><path d="M3 21h18M5 21V8l7-5 7 5v13" /><path d="M9 21v-6h6v6" /></svg>; }
export function WrenchIcon() { return <svg {...svg}><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z" /></svg>; }
export function CarIcon() { return <svg {...svg}><path d="M3 13l2-6h14l2 6v5h-3M3 13v5h3M3 13h18" /><circle cx="7.5" cy="18" r="1.5" /><circle cx="16.5" cy="18" r="1.5" /></svg>; }
export function PersonIcon() { return <svg {...svg}><circle cx="12" cy="8" r="4" /><path d="M4 21c.8-4.5 4-7 8-7s7.2 2.5 8 7" /></svg>; }
export function CalendarIcon() { return <svg {...svg}><rect x="4" y="5" width="16" height="16" rx="2" /><path d="M4 10h16M8 3v4M16 3v4" /></svg>; }
export function PhoneIcon() { return <svg {...svg}><rect x="7" y="2" width="10" height="20" rx="2.5" /><path d="M11 18h2" /></svg>; }
export function GlobeIcon() { return <svg {...svg}><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></svg>; }
export function IdCardIcon() { return <svg {...svg}><rect x="2.5" y="5" width="19" height="14" rx="2" /><circle cx="8" cy="11" r="2" /><path d="M5 16c.6-1.6 5.4-1.6 6 0M14 10h4M14 14h4" /></svg>; }
export function ClockIcon() { return <svg {...svg}><circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" /></svg>; }
export function RouteIcon() { return <svg {...svg}><circle cx="6" cy="19" r="2" /><circle cx="18" cy="5" r="2" /><path d="M8 19h8a3 3 0 0 0 0-6H8a3 3 0 0 1 0-6h8" /></svg>; }
export function UserSwitchIcon() { return <svg {...svg}><circle cx="15" cy="8" r="3.5" /><path d="M9 20a6 6 0 0 1 12 0" /><path d="M2 8h6m-2-2 2 2-2 2M8 14H2m2-2-2 2 2 2" /></svg>; }
export function StarIcon() { return <svg {...svg}><path d="m12 3 2.8 5.8 6.2.9-4.5 4.4 1 6.2L12 17.4l-5.5 2.9 1-6.2L3 9.7l6.2-.9z" /></svg>; }
/** Reject (a decision), distinct from Cancel (closing the dialog). */
export function BanIcon() { return <svg {...svg}><circle cx="12" cy="12" r="9" /><path d="m5.6 5.6 12.8 12.8" /></svg>; }
/** "Back" arrow: always points left (user decision 2026-12-12); sized by `.back-icon`. */
export function BackIcon() { return <svg {...svg} className="back-icon"><path d="M19 12H5m6 6-6-6 6-6" /></svg>; }
