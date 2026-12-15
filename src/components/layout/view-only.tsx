"use client";

import { createContext, useContext, type ReactNode } from "react";

/**
 * True while an Admin or Developer views another account ("View as"). Pages
 * hide write controls then, so nothing looks available that the server would
 * refuse; the server refuses every write in that view regardless
 * (`authorize`, `user.viewedBy`).
 */
const ViewOnlyContext = createContext(false);

export function ViewOnlyProvider({ value, children }: Readonly<{ value: boolean; children: ReactNode }>) {
  return <ViewOnlyContext.Provider value={value}>{children}</ViewOnlyContext.Provider>;
}

export function useViewOnly(): boolean {
  return useContext(ViewOnlyContext);
}
