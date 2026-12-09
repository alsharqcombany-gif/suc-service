/** Small inline icons for the Worker task forms (decorative: callers add text or aria-label). */
type IconProps = Readonly<{ size?: number }>;

function Svg({ size = 20, children }: Readonly<{ size?: number; children: React.ReactNode }>) {
  return <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false" fill="currentColor">{children}</svg>;
}

export const ClipboardIcon = ({ size }: IconProps) => (
  <Svg size={size}><path d="M9 2h6a1 1 0 0 1 1 1v1h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2V3a1 1 0 0 1 1-1Zm1 2v2h4V4h-4ZM6 6v14h12V6h-2v1a1 1 0 0 1-1 1H9a1 1 0 0 1-1-1V6H6Zm9.3 4.3 1.4 1.4-5.2 5.2-3.2-3.2 1.4-1.4 1.8 1.8 3.8-3.8Z" /></Svg>
);
export const GearIcon = ({ size }: IconProps) => (
  <Svg size={size}><path d="M19.4 13a7.7 7.7 0 0 0 0-2l2.1-1.6-2-3.5-2.5 1a7.6 7.6 0 0 0-1.7-1L15 3h-4l-.4 2.9a7.6 7.6 0 0 0-1.7 1l-2.5-1-2 3.5L6.6 11a7.7 7.7 0 0 0 0 2l-2.1 1.6 2 3.5 2.5-1a7.6 7.6 0 0 0 1.7 1L11 21h4l.4-2.9a7.6 7.6 0 0 0 1.7-1l2.5 1 2-3.5L19.4 13ZM13 15.5a3.5 3.5 0 1 1 0-7 3.5 3.5 0 0 1 0 7Z" transform="translate(-1 0)" /></Svg>
);
export const CarIcon = ({ size }: IconProps) => (
  <Svg size={size}><path d="M5.2 5.6A2 2 0 0 1 7.1 4h9.8a2 2 0 0 1 1.9 1.6L20 10h.5a1.5 1.5 0 0 1 1.5 1.5V17a1 1 0 0 1-1 1h-1v1.5a1.5 1.5 0 0 1-3 0V18H7v1.5a1.5 1.5 0 0 1-3 0V18H3a1 1 0 0 1-1-1v-5.5A1.5 1.5 0 0 1 3.5 10H4l1.2-4.4ZM7.1 6l-1 4h11.8l-1-4H7.1ZM6.5 15a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Zm11 0a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z" /></Svg>
);
export const BarsIcon = ({ size }: IconProps) => (
  <Svg size={size}><path d="M3 15h3v6H3v-6Zm5-4h3v10H8V11Zm5-4h3v14h-3V7Zm5-4h3v18h-3V3Z" /></Svg>
);
export const PeopleIcon = ({ size }: IconProps) => (
  <Svg size={size}><path d="M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm8 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM1 20c0-3.3 3.6-6 8-6s8 2.7 8 6v1H1v-1Zm17.5 1v-1c0-1.9-.8-3.6-2.1-4.9 3.6.3 6.6 2.4 6.6 4.9v1h-4.5Z" /></Svg>
);
export const CameraIcon = ({ size }: IconProps) => (
  <Svg size={size}><path d="M9 3h6l1.8 2H20a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h3.2L9 3Zm3 15a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0-2.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Z" /></Svg>
);
export const EyeIcon = ({ size }: IconProps) => (
  <Svg size={size}><path d="M12 5c5 0 9 4.5 10 7-1 2.5-5 7-10 7S3 14.5 2 12c1-2.5 5-7 10-7Zm0 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0-2a2 2 0 1 1 0-4 2 2 0 0 1 0 4Z" /></Svg>
);
export const PlayIcon = ({ size }: IconProps) => (
  <Svg size={size}><path d="M7 4.5v15a1 1 0 0 0 1.5.9l12-7.5a1 1 0 0 0 0-1.8l-12-7.5A1 1 0 0 0 7 4.5Z" /></Svg>
);
export const CloseIcon = ({ size }: IconProps) => (
  <Svg size={size}><path d="m6.4 5 5.6 5.6L17.6 5 19 6.4 13.4 12l5.6 5.6-1.4 1.4-5.6-5.6L6.4 19 5 17.6l5.6-5.6L5 6.4 6.4 5Z" /></Svg>
);
export const ChevronIcon = ({ size }: IconProps) => (
  <Svg size={size}><path d="m6.4 8.6 5.6 5.6 5.6-5.6L19 10l-7 7-7-7 1.4-1.4Z" /></Svg>
);
export const PlusIcon = ({ size }: IconProps) => (
  <Svg size={size}><path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5Z" /></Svg>
);
