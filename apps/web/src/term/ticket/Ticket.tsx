"use client";

import type { MarketDetail, Side } from "@thyris/core";

/** Placeholder until the ticket lands (R4). */
export function Ticket(_: { m: MarketDetail; side: Side; setSide: (s: Side) => void; onSubmitted?: () => void }) {
  return <p className="t-empty">Ticket</p>;
}
