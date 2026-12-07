"use client";

import type { PositionView } from "@/lib/positions";

/** Placeholders until the positions work lands (R4). */
export function usePositionViews(): PositionView[] {
  return [];
}
export function PositionsTabs(_: { className?: string }) {
  return <p className="t-empty">Positions</p>;
}
export function PositionCard(_: { mint: string; symbol: string }) {
  return null;
}
export function AccountCard() {
  return null;
}
