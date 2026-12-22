const line = { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.8, strokeLinecap: "round", strokeLinejoin: "round", "aria-hidden": true, focusable: false } as const;

/** Directional icons (reply, forward, back) are mirrored in RTL by CSS (`.chat-flip`). */
export const ReplyIcon = () => <svg {...line} className="chat-flip"><path d="M9 7 4 12l5 5" /><path d="M4 12h9a7 7 0 0 1 7 7" /></svg>;
export const ForwardIcon = () => <svg {...line} className="chat-flip"><path d="m15 7 5 5-5 5" /><path d="M20 12h-9a7 7 0 0 0-7 7" /></svg>;
export const BackArrowIcon = () => <svg {...line} className="chat-flip"><path d="M20 12H5m6-6-6 6 6 6" /></svg>;
export const CopyIcon = () => <svg {...line}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15H4V4h11v1" /></svg>;
export const ChevronDownIcon = () => <svg {...line}><path d="m6 9 6 6 6-6" /></svg>;
export const SidebarIcon = () => <svg {...line}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M15 4v16" /></svg>;
export const CloseIcon = () => <svg {...line}><path d="M6 6l12 12M18 6 6 18" /></svg>;
export const AttachIcon = () => <svg {...line}><path d="M12 5v14M5 12h14" /></svg>;
/** A push pin: a chat pinned to the top of the list (2026-12-22). */
export const ChatPinIcon = () => <svg {...line}><path d="M9 4h6l-1 5 3 3v2H7v-2l3-3z" /><path d="M12 14v6" /></svg>;
export const PinIcon = () => <svg {...line}><path d="M12 21s7-6.2 7-12a7 7 0 0 0-14 0c0 5.8 7 12 7 12z" /><circle cx="12" cy="9" r="2.5" /></svg>;
export const PhotoIcon = () => <svg {...line}><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="9" cy="10" r="2" /><path d="m21 16-5-5-9 9" /></svg>;
export const VoiceIcon = () => <svg {...line}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></svg>;

const tick = { ...line, viewBox: "0 0 18 12", strokeWidth: 1.6 } as const;
export const SentTick = () => <svg {...tick}><path d="m4 6.5 3.5 3.5L14 2.5" /></svg>;
export const ReadTicks = () => <svg {...tick}><path d="m1 6.5 3.5 3.5L11 2.5M8 9l1 1 7-7.500" /></svg>;
export const PendingClock = () => <svg {...line}><circle cx="12" cy="12" r="8.5" /><path d="M12 7.500V12l3 2" /></svg>;
export const GroupIcon = () => <svg {...line}><circle cx="9" cy="8" r="3" /><path d="M3 20a6 6 0 0 1 12 0" /><circle cx="17" cy="9" r="2.5" /><path d="M16 14.2a5 5 0 0 1 5 5.8" /></svg>;
export const NewGroupIcon = () => <svg {...line}><circle cx="9" cy="8" r="3" /><path d="M3 20a6 6 0 0 1 12 0" /><path d="M19 7v6M16 10h6" /></svg>;
export const ArchiveIcon = () => <svg {...line}><rect x="3" y="4" width="18" height="4" rx="1" /><path d="M5 8v11h14V8M10 12h4" /></svg>;
