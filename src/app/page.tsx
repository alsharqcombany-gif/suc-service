import { redirect } from "next/navigation";
import { defaultLocale, getLocalizedPath } from "@/i18n/config";

export default function HomePage() {
  redirect(getLocalizedPath(defaultLocale, "start"));
}
