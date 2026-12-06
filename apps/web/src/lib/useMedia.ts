"use client";

import { createContext, useContext, useSyncExternalStore } from "react";

/**
 * What the server guessed about the device (app/app/layout.tsx: Sec-CH-UA-Mobile, else the user agent).
 * It only picks the first render, so a phone gets the phone layout in the HTML instead of a desktop
 * grid that flips after hydration. The real media query takes over right after.
 */
export const ServerDesktop = createContext(true);

export function useMedia(query: string, serverValue = true): boolean {
  return useSyncExternalStore(
    (cb) => {
      const mq = window.matchMedia(query);
      mq.addEventListener("change", cb);
      return () => mq.removeEventListener("change", cb);
    },
    () => window.matchMedia(query).matches,
    () => serverValue,
  );
}

/** Matches the lg breakpoint (1024px). */
export function useIsDesktop(): boolean {
  return useMedia("(min-width: 1024px)", useContext(ServerDesktop));
}
