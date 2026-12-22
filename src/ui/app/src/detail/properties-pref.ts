import { useCallback, useState } from "react";

/** The drawer preference is independent of the record page's Details rail. */
export const PROPERTIES_KEY = "staple:drawer-properties";

export function readPropertiesOpen(): boolean {
  try {
    return window.localStorage.getItem(PROPERTIES_KEY) === "open";
  } catch {
    return false;
  }
}

export function writePropertiesOpen(open: boolean): void {
  try {
    window.localStorage.setItem(PROPERTIES_KEY, open ? "open" : "closed");
  } catch {
    // The mounted drawer still keeps the choice in React state.
  }
}

export function usePropertiesOpen() {
  const [open, setOpen] = useState(readPropertiesOpen);
  const change = useCallback((next: boolean) => {
    setOpen(next);
    writePropertiesOpen(next);
  }, []);
  return [open, change] as const;
}
