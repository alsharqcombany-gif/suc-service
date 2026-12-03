import Image from "next/image";
import logoMark from "../../../assets/suc-logo-mark-transparent.png";
import arabicTagline from "../../../assets/suc-logo-arabic-tagline.png";

type SUCServiceLogoProps = Readonly<{
  className?: string;
  priority?: boolean;
  size?: "default" | "compact";
}>;

export function SUCServiceLogo({ className, priority = false, size = "default" }: SUCServiceLogoProps) {
  const rootClassName = ["suc-service-logo", size === "compact" && "suc-service-logo--compact", className]
    .filter(Boolean)
    .join(" ");

  return (
    <div className={rootClassName} role="img" aria-label="SUC Services">
      <div className="suc-service-logo__lockup" lang="en" dir="ltr">
        <Image className="suc-service-logo__mark" src={logoMark} alt="" priority={priority} />
        <span className="suc-service-logo__divider" aria-hidden="true" />
        <span className="suc-service-logo__service">Service</span>
      </div>
      <Image
        className="suc-service-logo__tagline"
        src={arabicTagline}
        alt=""
        lang="ar"
        priority={priority}
      />
    </div>
  );
}
