type AuthNoticeProps = Readonly<{ tone: "danger" | "success" | "warning"; children: string; id?: string }>;

/** Inline form message using the design system's `.notice` tones. */
export function AuthNotice({ tone, children, id }: AuthNoticeProps) {
  return (
    <p className={`notice tone-${tone}`} id={id} role={tone === "danger" ? "alert" : "status"}>
      {children}
    </p>
  );
}
