"use client";

import { SLOT_SECONDS_EST } from "@thyris/core";
import { useEffect, useState } from "react";

/**
 * Cluster slot as last reported by the indexer stream, extrapolated between messages at the
 * measured slot time. Used for the "Waiting for fill" countdown, never for math the engine relies on.
 */
let lastSlot = 0;
let lastAt = 0;

export function noteSlot(slot: number) {
  if (!Number.isFinite(slot) || slot <= lastSlot) return;
  lastSlot = slot;
  lastAt = typeof performance !== "undefined" ? performance.now() : Date.now();
}

export function slotNow(): number {
  if (!lastSlot) return 0;
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  return lastSlot + Math.floor((now - lastAt) / (SLOT_SECONDS_EST * 1000));
}

/** Re-render every `ms` with the estimated slot. */
export function useSlotNow(ms = 500): number {
  const [s, setS] = useState(0);
  useEffect(() => {
    setS(slotNow());
    const t = setInterval(() => setS(slotNow()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return s;
}
