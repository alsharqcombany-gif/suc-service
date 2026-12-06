"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** Short confirmation message using the design-system `.toast`. */
export function useToast() {
  const [message, setMessage] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const show = useCallback((text: string) => {
    setMessage(text);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setMessage(null), 3200);
  }, []);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const node = <div className={`toast${message ? " show" : ""}`} role="status" aria-live="polite">{message ?? ""}</div>;
  return { show, node };
}
