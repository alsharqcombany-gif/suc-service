"use client";

import { PageError } from "@/components/layout/page-status";
import "./globals.css";

/** The root layout itself failed: this replaces the whole document. */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="ar" dir="rtl">
      <body><PageError error={error} retry={retry} /></body>
    </html>
  );
}
