
/** Small inline icons for the Worker task forms (decorative: callers add text or aria-label). */
type IconProps = Readonly<{ size?: number }>;

function Svg({ size = 20, children }: Readonly<{ size?: number; children: React.ReactNode }>) {
  return <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false" fill="currentColor">{children}</svg>;
}

export const PersonIcon = ({ size }: IconProps) => (
  <Svg size={size}><path d="M12 12a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9Zm-8.5 8.5c0-3.9 3.8-6.5 8.5-6.5s8.5 2.6 8.5 6.5a.5.5 0 0 1-.5.5H4a.5.5 0 0 1-.5-.5Z" /></Svg>
);
export const PeopleIcon = ({ size }: IconProps) => (
  <Svg size={size}><path d="M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm8 0a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM1 20c0-3.3 3.6-6 8-6s8 2.7 8 6v1H1v-1Zm17.5 1v-1c0-1.9-.8-3.6-2.1-4.9 3.6.3 6.6 2.4 6.6 4.9v1h-4.5Z" /></Svg>
);
export const CameraIcon = ({ size }: IconProps) => (
  <Svg size={size}><path d="M9 3h6l1.8 2H20a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h3.2L9 3Zm3 15a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0-2.5a2.5 2.5 0 1 1 0-5 2.5 2.5 0 0 1 0 5Z" /></Svg>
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
export const CheckIcon = ({ size }: IconProps) => (
  <Svg size={size}><path d="m9.4 18.4-6-6L5.2 10.6l4.2 4.2 9.4-9.4 1.8 1.8L9.4 18.4Z" /></Svg>
);
/** A drawn car: vehicles have no pictures of their own. */
export const CarPicture = () => (
  <svg viewBox="0 0 120 60" aria-hidden="true" focusable="false">
    <ellipse cx="60" cy="54" rx="50" ry="3.5" fill="var(--suc-color-border)" />
    <path d="M8 46V33c0-2.6 1.8-4.8 4.300-5.400L29 24l14-12.500A10 10 0 0 1 49.700 9H74a12 12 0 0 1 8.700 3.700L93 24l13 2.800a7.500 7.500 0 0 1 6 7.300V44a3 3 0 0 1-3 3H9a1 1 0 0 1-1-1Z" fill="var(--suc-color-accent)" />
    <path d="M36 25 47.600 14.800A6 6 0 0 1 51.600 13.300H60V25H36Zm28-11.700h9.600a7.500 7.500 0 0 1 5.500 2.400L87.600 25H64V13.300Z" fill="var(--suc-color-accent-soft)" />
    <path d="M8 38h104v2H8z" fill="var(--suc-color-brand)" opacity=".35" />
    <path d="M106 31h6v4h-4a2 2 0 0 1-2-2v-2Z" fill="#fde68a" /><path d="M8 32h5v4H8z" fill="#f59e9e" /><path d="M66 29h7v2h-7zM38 29h7v2h-7z" fill="var(--suc-color-brand)" />
    <g><circle cx="31" cy="46" r="9.500" fill="var(--suc-color-text)" /><circle cx="31" cy="46" r="4.500" fill="var(--suc-color-border)" /><circle cx="89" cy="46" r="9.500" fill="var(--suc-color-text)" /><circle cx="89" cy="46" r="4.500" fill="var(--suc-color-border)" /></g>
  </svg>
);
