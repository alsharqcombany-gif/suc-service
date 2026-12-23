"use client";

import { PageError } from "@/components/layout/page-status";

/** Any page that fails to load or render. */
export default function LocaleError({ error, retry }: { error: unknown; retry: () => void }) {
  return <PageError error={error} retry={retry} />;
}
